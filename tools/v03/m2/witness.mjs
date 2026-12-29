import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { groth16 } from 'snarkjs';
import { SIGNALS, encodePoints, hash, scalar, signalValues, uint } from '../codec.mjs';
import { json } from './setup.mjs';

export function binding(keys, bindingContext) {
  return { nk: scalar(keys.nk.value), trapdoor: scalar(keys.trap.value), bindingContext };
}

// Single source of witness layout for M0 vectors and M1 wallet replay.
// Deliberately omit redundant holder/token/policy inputs on the archive slots.
export function admission(keys, { holder, live }, rows, statement) {
  assert.equal(rows.length, 2);
  const content = rows.map(r => uint(r.contentHash, 256));
  const { policyTag, scope, threshold, deadline, sessionDigestField } = statement;
  return {
    nk: scalar(keys.nk.value), trapdoor: scalar(keys.trap.value),
    holder: uint(holder.holder, 160), holderIndex: holder.path.index, holderSiblings: holder.path.siblings,
    tokenId: live.tokenId, statusWord: live.statusWord, validitySiblings: live.path.siblings,
    archiveIndex: rows.map(r => r.path.index), archiveSiblings: rows.map(r => r.path.siblings),
    recordIndex: rows.map(r => r.recordIndex), expOrdinal: rows.map(r => r.expOrdinal),
    recordValidUntil: rows.map(r => r.recordValidUntil),
    contentHi: content.map(x => x >> 128n), contentLo: content.map(x => x & ((1n << 128n) - 1n)),
    holderRoot: holder.path.root, archiveRoot: rows[0].path.root, validityRoot: live.path.root,
    policyTag, scope, threshold, deadline, sessionDigestField,
  };
}

export function expected(name, input) {
  const values = name === 'HolderBind' ? { C: hash('COMMIT', input.nk, input.trapdoor) } :
    { nullifier: hash('NULLIFIER', input.nk, input.scope) };
  for (const key of SIGNALS[name].slice(1)) values[key] = input[key];
  return signalValues(name, values);
}

function canonical(input) {
  for (const x of Object.values(input).flat(2)) {
    if (typeof x === 'string') assert.match(x, /^(0|[1-9][0-9]*)$/);
    scalar(x);
  }
}

export async function circuit(dir, name) {
  const base = dir + '/' + name;
  const wasm = base + '_js/' + name + '.wasm';
  const vk = json(base + '.vk.json');
  const build = createRequire(import.meta.url)(base + '_js/witness_calculator.js');
  const calculator = await build(readFileSync(wasm));
  async function witness(input) {
    canonical(input);
    const values = await calculator.calculateWitness(input, true);
    return values.slice(1, 1 + SIGNALS[name].length);
  }
  async function prove(input) {
    canonical(input);
    const check = expected(name, input);
    const start = performance.now();
    const { proof, publicSignals } = await groth16.fullProve(input, wasm, base + '.zkey');
    const ms = Math.round(performance.now() - start);
    assert.deepEqual(publicSignals.map(BigInt), check);
    const verifyStart = performance.now();
    assert(await groth16.verify(vk, publicSignals, proof));
    const verifyMs = Math.round((performance.now() - verifyStart) * 10) / 10;
    const { a, b, c } = encodePoints(proof);
    return { points: [a, b, c], signals: check, proof, ms, verifyMs };
  }
  return { witness, prove, vk };
}
