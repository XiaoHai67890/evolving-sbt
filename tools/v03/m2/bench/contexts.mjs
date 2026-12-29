// M2 verifier experiment only. No state source, gate, or proving-key changes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { curves } from 'snarkjs';
import { SIGNALS, uint } from '../../codec.mjs';
import { artifact, json } from '../setup.mjs';

const read = path => readFileSync(path, 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const positions = ['policyTag', 'scope', 'threshold'].map(k => SIGNALS.PrivateAdmission.indexOf(k));
assert.deepEqual(positions, [4, 5, 6]);
export const context = signals => positions.map(i => signals[i]);

function once(source, needle, replacement) {
  assert.equal(source.split(needle).length, 2, 'Unsupported verifier layout: ' + needle);
  return source.replace(needle, () => replacement);
}

// IC[0] is the constant term. Public signal i uses IC[i+1].
// Six terms, including validityRoot and nullifier, always stay dynamic.
const terms = positions.map(i =>
  `g1_mulAccC(_pVk, IC${i + 1}x, IC${i + 1}y, calldataload(add(pubSignals, ${32 * i})))`);
const initial = 'mstore(_pVk, IC0x)\n                mstore(add(_pVk, 32), IC0y)';
const declaration = 'contract PrivateAdmissionVerifier {';
const entry = 'uint[9] calldata _pubSignals) public view returns (bool) {';

function shared(source) {
  source = once(source, declaration, `import {AdmissionContextCache} from "./AdmissionContextCache.sol";
contract SharedVerifier is AdmissionContextCache {
    function _contextBases() internal pure override returns (uint256[2][4] memory) {
        return [[IC0x, IC0y], [IC5x, IC5y], [IC6x, IC6y], [IC7x, IC7y]];
    }`);
  source = once(source, entry, entry + `
        (uint256 cx, uint256 cy) = _preparedContext(_pubSignals[4], _pubSignals[5], _pubSignals[6]);`);
  source = once(source, 'function checkPairing(pA, pB, pC, pubSignals, pMem)',
    'function checkPairing(pA, pB, pC, pubSignals, pMem, cx1, cy1)');
  source = once(source, 'checkPairing(_pA, _pB, _pC, _pubSignals, pMem)',
    'checkPairing(_pA, _pB, _pC, _pubSignals, pMem, cx, cy)');
  return once(source, initial, `switch cx1
                case 0 {
                    ${initial}
                    ${terms.join('\n                    ')}
                }
                default {
                    mstore(_pVk, sub(cx1, 1))
                    mstore(add(_pVk, 32), cy1)
                }`);
}

// A separate, single-context experiment. Derive the constant from the very
// same public VK with snarkjs. Never take a caller-supplied point.
async function fixed(source, vk, scalars) {
  assert.equal(vk.nPublic, 9);
  const { G1 } = await curves.getCurveFromName(vk.curve);
  const point = i => G1.fromObject(vk.IC[i].map(BigInt));
  let sum = point(0);
  for (const [j, i] of positions.entries()) {
    sum = G1.add(sum, G1.timesScalar(point(i + 1), scalars[j]));
  }
  const [x, y] = G1.toObject(G1.toAffine(sum));
  const guard = positions.map((i, j) => `_pubSignals[${i}] != ${scalars[j]}`).join(' || ');
  source = once(source, declaration, 'contract FixedVerifier {');
  source = once(source, entry, entry + '\n        if (' + guard + ') return false;');
  return once(source, initial, `mstore(_pVk, ${x})\n                mstore(add(_pVk, 32), ${y})`);
}

export async function compileContexts(dir, { policyTag, scope, threshold }) {
  const scalars = [uint(policyTag, 248), uint(scope, 248), uint(threshold, 2)];
  assert([1n, 2n].includes(scalars[2]));
  const manifest = json(dir + '/manifest.json');
  const temp = mkdtempSync(dir + '/compare-');
  try {
    mkdirSync(temp + '/src');
    const input = read(dir + '/src/PrivateAdmissionVerifier.sol');
    assert.equal(sha(input), manifest.files['src/PrivateAdmissionVerifier.sol']);
    const source = terms.reduce((s, term) => once(s, term, ''), input);
    const files = {
      AdmissionContextCache: read(new URL('./AdmissionContextCache.sol', import.meta.url)),
      SharedVerifier: shared(source),
      FixedVerifier: await fixed(source, json(dir + '/PrivateAdmission.vk.json'), scalars),
    };
    const fingerprint = {};
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(temp + '/src/' + name + '.sol', text);
      fingerprint[name + '.sol'] = sha(text);
    }
    execFileSync('forge', ['build', '--root', temp, '--offline', ...manifest.inputs.solidity]);
    for (const name of ['SharedVerifier', 'FixedVerifier']) {
      const hex = artifact(temp, name).deployedBytecode.object;
      fingerprint[name + '.runtime'] = sha(Buffer.from(hex.slice(2), 'hex'));
    }
    const folder = 'contexts-' + sha(JSON.stringify(fingerprint));
    const path = dir + '/' + folder;
    try {
      renameSync(temp, path);
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
      for (const name of ['SharedVerifier', 'FixedVerifier']) {
        assert.deepEqual(artifact(temp, name).bytecode, artifact(path, name).bytecode);
        assert.deepEqual(artifact(temp, name).deployedBytecode, artifact(path, name).deployedBytecode);
      }
    }
    return { path, folder, fingerprint };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
