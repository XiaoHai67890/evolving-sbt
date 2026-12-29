import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SIGNALS } from '../codec.mjs';
import { cache, parameters, snark } from './parameters.mjs';
import { verifier } from './verifier.mjs';

const read = path => readFileSync(path, 'utf8');
export const json = path => JSON.parse(read(path));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashes = (dir, paths) => Object.fromEntries(paths.map(p => [p, sha(readFileSync(resolve(dir, p)))]));
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' });
const circom = 'tools/v03/node_modules/.bin/circom2';
const compileFlags = ['-l', 'tools/v03/node_modules', '--O2', '--r1cs', '--wasm', '--sym'];
const solidity = ['--use', '0.8.30', '--evm-version', 'cancun', '--optimize', '--optimizer-runs', '200'];
const units = Object.keys(SIGNALS);
const sources = ['Binding', 'Eligibility', ...units].map(n => 'circuits/v03/' + n + '.circom');
const deps = ['tools/v03/package-lock.json', 'tools/v03/m2/package-lock.json', 'wallet/v03/package-lock.json'];
const tooling = ['parameters', 'setup', 'verifier'].map(n => 'tools/v03/m2/' + n + '.mjs');
export const artifact = (dir, name) => json(dir + '/out/' + name + '.sol/' + name + '.json');

function compile(name, dir) {
  const input = 'circuits/v03/' + name + '.circom';
  function constraints(flags) {
    const output = run(circom, input, ...flags, '--output', dir);
    const count = type => Number(output.match(new RegExp(type + ': ([0-9]+)'))[1]);
    assert.equal(count('public outputs'), 1);
    assert.equal(count('public inputs'), SIGNALS[name].length - 1);
    return count('non-linear constraints') + count('(?<!non-)linear constraints');
  }
  // Keep only the O2 R1CS. O1 is a compilation baseline, never a timing estimate.
  const o1 = constraints(['-l', 'tools/v03/node_modules', '--O1', '--r1cs']);
  const o2 = constraints(compileFlags);
  const signals = SIGNALS[name];
  const sym = read(dir + '/' + name + '.sym').split('\n', signals.length);
  assert.deepEqual(sym.map((line, i) => {
    const [, index, , label] = line.split(',');
    assert.equal(Number(index), i + 1);
    return label;
  }), signals.map(key => 'main.' + key));
  console.log(name, 'O1', o1, 'O2', o2, 'public', signals.length);
  return { o1, o2, signals };
}

function build(dir, ptau, inputs) {
  const files = [];
  const circuits = {};
  const runtimes = {};
  mkdirSync(dir + '/src');
  function emit(name, zkey, specialized = false) {
    const path = 'src/' + name + '.sol';
    snark('zkey', 'export', 'solidityverifier', zkey, dir + '/' + path);
    writeFileSync(dir + '/' + path, verifier(read(dir + '/' + path), name, specialized));
    files.push(path);
  }
  function contribute(from, to) {
    snark('zkey', 'contribute', from, to, '-e=' + randomBytes(48).toString('hex'));
  }
  for (const name of units) {
    circuits[name] = compile(name, dir);
    const base = dir + '/' + name;
    const zkey = base + '.zkey';
    snark('groth16', 'setup', base + '.r1cs', ptau, base + '.initial');
    contribute(base + '.initial', zkey);
    snark('zkey', 'export', 'verificationkey', zkey, base + '.vk.json');
    const vk = json(base + '.vk.json');
    assert.equal(vk.nPublic, SIGNALS[name].length);
    assert.equal(vk.IC.length, vk.nPublic + 1);
    files.push(...['.r1cs', '.sym', '.zkey', '.vk.json', '_js/' + name + '.wasm',
      '_js/witness_calculator.js'].map(suffix => name + suffix));
    emit(name + 'Verifier', zkey);
    if (name === 'PrivateAdmission') {
      emit('ThresholdVerifier', zkey, true);
      contribute(base + '.initial', base + '.other');
      emit('OtherVerifier', base + '.other');
      rmSync(base + '.other');
    }
    rmSync(base + '.initial');
  }
  run('forge', 'build', '--root', dir, '--offline', ...solidity);
  for (const path of files.filter(p => p.endsWith('.sol'))) {
    const name = path.slice(4, -4);
    const hex = artifact(dir, name).deployedBytecode.object;
    assert.match(hex, /^0x[0-9a-fA-F]+$/);
    runtimes[name] = sha(Buffer.from(hex.slice(2), 'hex'));
    files.push('out/' + name + '.sol/' + name + '.json');
  }
  const manifest = { localTestOnly: true, inputs, circuits, runtimes, files: hashes(dir, files) };
  writeFileSync(dir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
}

export function setup() {
  const ptau = parameters();
  const inputs = { compiler: run(circom, '--version').trim(), compileFlags, solidity,
    forge: run('forge', '--version').split('\n')[0], snarkjs: json('tools/v03/m2/node_modules/snarkjs/package.json').version,
    sha256: hashes('.', [...sources, ...deps, ...tooling]), ptau: sha(readFileSync(ptau)) };
  const dir = cache + '/' + sha(JSON.stringify(inputs));
  if (!existsSync(dir)) {
    const temp = mkdtempSync(cache + '/build-');
    try {
      build(temp, ptau, inputs);
      renameSync(temp, dir);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  const manifest = json(dir + '/manifest.json');
  assert.deepEqual(manifest.inputs, inputs);
  assert.deepEqual(manifest.files, hashes(dir, Object.keys(manifest.files)), 'Changed local artifacts');
  console.log('Verified local artifact digests:', dir + '/manifest.json');
  return dir;
}
