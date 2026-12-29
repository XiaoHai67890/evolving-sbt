// Test the exact policy subcircuit used by PrivateAdmission without generating
// a separate proving key or exposing a new public signal in the profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pack } from '../codec.mjs';
import { cache } from './parameters.mjs';
import { select } from './select.mjs';

async function calculator() {
  mkdirSync(cache, { recursive: true });
  const tmp = mkdtempSync(cache + '/eligibility-');
  try {
    copyFileSync('circuits/v03/Eligibility.circom', tmp + '/Eligibility.circom');
    writeFileSync(tmp + '/Check.circom', 'pragma circom 2.2.3;\ninclude "Eligibility.circom";\ncomponent main = Eligibility();\n');
    execFileSync('tools/v03/node_modules/.bin/circom2',
      [tmp + '/Check.circom', '-l', 'tools/v03/node_modules', '--O2', '--wasm', '--output', tmp]);
    const build = createRequire(import.meta.url)(tmp + '/Check_js/witness_calculator.js');
    return await build(readFileSync(tmp + '/Check_js/Check.wasm'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function checkEligibility() {
  const calc = await calculator();
  const stats = { accepted: 0, rejected: 0, circuitOnly: 0 };
  const deadline = 100n;
  const holder = '0x1234', commitment = 1n, tokenId = 1n, policyTag = 2n;
  const row = (recordIndex, expOrdinal, recordValidUntil = 0n) =>
    ({ recordIndex, expOrdinal, recordValidUntil, tokenId, holder, policyTag });
  const bit = i => 1n << BigInt(i);
  const check = async (ok, records, { active = 1, until = 0n, superseded = 0n, claims = 0n, experiences = 0n } = {}) => {
    const threshold = records.length;
    const statusWord = pack({ active, namespaceValidUntil: until, supersededMask: superseded,
      revokedClaimMask: claims, revokedExpMask: experiences });
    const material = { holder: { commitment }, live: { statusWord }, masks: { superseded, claims, experiences }, records };
    const selected = select({ material: () => material }, holder, [tokenId], commitment,
      { threshold, deadline, policyTag });
    assert.equal(Boolean(selected), ok, 'wallet eligibility');
    // Feed exactly these rows to Circom even when the wallet stopped locally.
    const pair = threshold === 1 ? [records[0], records[0]] : records;
    const input = { statusWord, threshold, deadline, recordIndex: pair.map(r => r.recordIndex),
      expOrdinal: pair.map(r => r.expOrdinal), recordValidUntil: pair.map(r => r.recordValidUntil) };
    const witness = calc.calculateWitness(input, true);
    if (ok) {
      assert.equal((await witness)[1], BigInt(2 - threshold));
      stats.accepted++;
    } else {
      await assert.rejects(witness);
      stats.rejected++;
    }
  };

  // Isolated rows are predicate fixtures, not full append-only histories.
  for (let i = 0; i < 32; i++) {
    for (let e = 0; e <= i; e++) {
      const item = row(i, e, deadline);
      await check(true, [item], { until: deadline });
      await check(false, [item], { superseded: bit(i) });
      await check(false, [item], { claims: bit(i) });
      await check(false, [item], { superseded: bit(i), claims: bit(i) });
      await check(false, [item], { experiences: bit(e) });
      if (i !== e) await check(true, [item], { claims: bit(e), experiences: bit(i) });
    }
  }
  const a = row(0, 0), b = row(31, 1, deadline);
  await check(true, [a, b]);
  await check(true, [b, a], { superseded: bit(1) });
  await check(false, [a, b], { active: 0 });
  await check(false, [a, b], { until: deadline - 1n });
  await check(false, [a, row(31, 1, deadline - 1n)]);
  await check(false, [a, row(31, 0)]);
  await check(false, [a, b], { experiences: bit(1) });
  await check(false, [b, a], { claims: bit(31) });

  const good = { statusWord: 1n, threshold: 2, deadline, recordIndex: [0, 31],
    expOrdinal: [0, 1], recordValidUntil: [0n, deadline] };
  for (const bad of [
    { threshold: 0 }, { threshold: 3 }, { threshold: 1 }, { deadline: 1n << 64n },
    { statusWord: (1n << 161n) | 1n }, { recordIndex: [0, 32] }, { expOrdinal: [0, 32] },
    { recordIndex: [0, 1], expOrdinal: [0, 2] }, { recordValidUntil: [0n, 1n << 64n] },
    { threshold: 1, recordIndex: [0, 0], expOrdinal: [0, 0] },
  ]) {
    await assert.rejects(calc.calculateWitness({ ...good, ...bad }, true));
    stats.circuitOnly++;
  }
  assert.equal((await calc.calculateWitness(good, true))[1], 0n);
  console.log('Wallet and eligibility circuit checks:', stats);
  return stats;
}
