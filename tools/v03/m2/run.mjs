import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { withChain } from '../../../wallet/v03/test/local.mjs';
import { setup, json } from './setup.mjs';
import { circuit } from './witness.mjs';
import { vectors } from './checks.mjs';
import { checkEligibility } from './eligibility.mjs';
import { exercise } from './onchain.mjs';

try {
  const compare = process.argv.includes('--compare') ? (await import('./bench/compare.mjs')).compare : undefined;
  const dir = setup();
  const bind = await circuit(dir, 'HolderBind');
  const admit = await circuit(dir, 'PrivateAdmission');
  const report = { startedAt: new Date().toISOString(), node: process.version,
    chainId: 31337, hardfork: 'cancun', localTestOnly: true,
    artifacts: json(dir + '/manifest.json'), vectors: await vectors(bind, admit) };
  report.eligibility = await checkEligibility();
  await withChain(ctx => exercise(ctx, dir, bind, admit, report, compare));
  const matrix = json('spec/v03/acceptance.json');
  report.cases = [];
  for (const id of ['D1', 'X06', 'X07']) {
    const { cases } = matrix.find(group => group.id === id);
    assert.deepEqual(Object.keys(report[id]).sort(), cases.map(c => c.id).sort());
    for (const c of cases) {
      const result = report[id][c.id];
      const gatePending = c.id === 'X07.14';
      assert.equal(result.testedAt, gatePending ? 'verifier' : c.layer);
      if (result.receipt) assert(report.receipts.some(tx => tx.name === result.receipt));
      // No admission contract or terminal runs in M2. Only M3 can observe these counters.
      report.cases.push({ id: c.id, change: c.change, expected: c.expect, expectedLayer: c.layer,
        expectedDelta: c.delta, observedDelta: null, ...result,
        status: gatePending ? 'verifier passed, gate pending M3' : 'passed' });
    }
    delete report[id];
  }
  report.finishedAt = new Date().toISOString();
  const path = dir + (compare ? '/comparison.json' : '/measurements.json');
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
  console.log('PASS M2: D1, X06, X07 verifier checks, D6 proof refresh. No gate or consumption.');
  console.log('Report after Anvil shutdown:', path);
} finally {
  await globalThis.curve_bn128?.terminate();
}
