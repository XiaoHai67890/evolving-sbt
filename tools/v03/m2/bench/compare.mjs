import assert from 'node:assert/strict';
import { id, keccak256, toBeHex } from 'ethers';
import { boundaries } from '../checks.mjs';
import { check, deploy, measure, session, substitutions } from '../onchain.mjs';
import { admission } from '../witness.mjs';
import { compileContexts, context } from './contexts.mjs';
import { compareMasks } from './masks.mjs';

async function scopeChecks({ p, admit, data, keys, sessionAB, samples }, shared, fixed, reference) {
  const { alice, bob, controller } = p.roles;
  const original = samples[0].signals;
  const south = session(p, bob, { entranceId: id('south'), relayer: controller.address, nonce: toBeHex(7, 16) });
  const single = { ...session(p, bob, { nonce: toBeHex(8, 16) }), threshold: 1 };
  const independent = session(p, bob, { eventId: id('another-event'), nonce: toBeHex(9, 16) });
  const checks = {};
  for (const [label, who, token, statement, sameN, sameContext] of [
    ['south', bob, 1n, south, true, true],
    ['otherToken', bob, 2n, sessionAB, true, true],
    ['otherThreshold', bob, 1n, single, true, false],
    ['otherAccount', alice, 3n, sessionAB, false, true],
    ['otherEvent', bob, 1n, independent, false, false],
  ]) {
    const material = data.sync.material(who.address, token);
    const second = statement.threshold === 1 ? 0 : token === 1n ? 2 : 1;
    const rows = [material.records[0], material.records[second]];
    const result = await admit.prove(admission(who === alice ? keys.ka : keys.kb, material, rows, statement));
    assert.equal(result.signals[0] === original[0], sameN, label);
    if (label === 'south') assert.notEqual(result.signals[8], original[8]);
    if (label === 'otherToken') assert.deepEqual(result.signals, samples[2].signals);
    for (const v of [reference, shared]) await check(p, v, result.points, result.signals, true);
    await check(p, fixed, result.points, result.signals, sameContext);
    checks[label] = { sameNullifier: result.signals[0] === original[0], fixedContextMatches: sameContext };
  }
  return checks;
}

export async function compare(args) {
  const { p, dir, bind, admit, data, keys, report, roots, wrong, reference, samples, sessionAB } = args;
  const baseline = await compareMasks(report, bind);
  const failures = await boundaries(baseline, keys.kb, data.material, sessionAB);
  assert.deepEqual(failures, report.rejectedWitnesses);
  report.masks.pairedRejections = failures.length;

  const { path, folder, fingerprint } = await compileContexts(dir, sessionAB);
  const shared = await deploy(p, path, 'SharedVerifier');
  const fixed = await deploy(p, path, 'FixedVerifier');
  const [ab, ac] = samples;
  const workshop = samples.at(-1);
  const prepare = async (proof, name) => {
    const receipt = await p.send(p.roles.admin, shared, 'prepareAdmissionContext', context(proof.signals), name);
    return Number(BigInt(receipt.gasUsed));
  };
  const missGas = await measure(p, shared, ab, 'conference.miss');
  const prepareGas = await prepare(ab, 'conference.prepare');
  const extra = {};
  await substitutions(p, admit, [shared, fixed], wrong, ab, roots, extra);
  assert.deepEqual(extra.X07, report.X07);
  for (const stale of [ab, ac]) {
    for (const v of [shared, fixed]) await check(p, v, stale.points, stale.signals.with(3, roots.V), false);
  }
  const scope = await scopeChecks(args, shared, fixed, reference);
  const workshopMiss = await measure(p, shared, workshop, 'workshop.miss');
  await check(p, fixed, workshop.points, workshop.signals, false);
  const workshopPrepare = await prepare(workshop, 'workshop.prepare');

  // These are direct verifier calls, including against pre-revocation snapshots.
  // Only M3 decides which snapshot a gate may accept at execution time.
  assert.equal(samples.length, report.proofs.length);
  for (const [i, result] of samples.entries()) {
    const row = report.proofs[i];
    const args = [...result.points, result.signals];
    const sharedData = shared.interface.encodeFunctionData('verifyProof', args);
    assert.equal(keccak256(sharedData), row.calldataHash);
    row.sharedGas = await measure(p, shared, result, row.label + '.shared');
    if (result !== workshop) {
      assert.deepEqual(context(result.signals), context(ab.signals));
      assert.equal(sharedData, fixed.interface.encodeFunctionData('verifyProof', args));
      row.fixedGas = await measure(p, fixed, result, row.label + '.fixed');
    }
    console.log(row.label, 'reference / threshold / shared / fixed', row.refGas, row.optGas,
      row.sharedGas, row.fixedGas ?? 'different context');
  }
  const deployment = name => p.txs.find(t => t.name === 'deploy.' + name).gas;
  const deployGas = { reference: deployment('PrivateAdmissionVerifier'), threshold: deployment('ThresholdVerifier'),
    shared: deployment('SharedVerifier'), fixed: deployment('FixedVerifier') };
  const conference = report.proofs.filter(row => row.threshold === 2);
  assert.equal(conference.length, 5);
  const median = key => conference.map(row => row[key]).toSorted((a, b) => a - b)[2];
  const medianGas = { reference: median('refGas'), threshold: median('optGas'),
    shared: median('sharedGas'), fixed: median('fixedGas') };
  const deltas = conference.map(row => [
    row.refGas - row.sharedGas, row.optGas - row.sharedGas,
    row.refGas - row.fixedGas, row.optGas - row.fixedGas,
  ]);
  for (const delta of deltas) assert.deepEqual(delta, deltas[0], 'Paired gas differences changed');
  const [sharedRef, sharedOpt, fixedRef, fixedOpt] = deltas[0];
  const amortize = (cost, saving) => saving <= 0 ? null : Math.max(0, Math.ceil(cost / saving));
  const breakEvenCalls = {
    sharedVsReference: amortize(deployGas.shared + prepareGas - deployGas.reference, sharedRef),
    sharedVsThreshold: amortize(deployGas.shared + prepareGas - deployGas.threshold, sharedOpt),
    fixedVsReference: amortize(deployGas.fixed - deployGas.reference, fixedRef),
    fixedVsThreshold: amortize(deployGas.fixed - deployGas.threshold, fixedOpt),
    sharedAlreadyDeployedVsMiss: amortize(prepareGas, missGas - report.proofs[0].sharedGas),
    fixedIfThresholdAlreadyDeployed: amortize(deployGas.fixed, fixedOpt),
  };
  report.comparison = { folder, fingerprint, deployGas, missGas, prepareGas, workshopMiss, workshopPrepare,
    threshold: 2, sampleCount: conference.length, medianGas, medianProveMs: median('ms'),
    scope, breakEvenCalls, substitutions: extra.X07, currentRootRejectsBothPriorProofs: true };
  console.log('Median direct verification gas (threshold 2)', medianGas);
  console.log('Gas for deployments', deployGas, 'conference preparation', prepareGas, 'miss', missGas);
  console.log('Break-even calls', breakEvenCalls);
}
