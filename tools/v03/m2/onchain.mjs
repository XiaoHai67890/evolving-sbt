// Real Verifier ABI, receipt and bytecode checks on an owned Cancun Anvil.
import assert from 'node:assert/strict';
import { Contract, ContractFactory, id, keccak256, recoverAddress, toBeHex } from 'ethers';
import { groth16 } from 'snarkjs';
import { chainId, deployProfile, ns, row } from '../../../wallet/v03/test/local.mjs';
import { StateSync } from '../../../wallet/v03/sync.ts';
import { FP, FR, SIGNALS, encodeSession, fixtureKeys, restoreFixture } from '../codec.mjs';
import { artifact } from './setup.mjs';
import { admission, binding } from './witness.mjs';
import { boundaries } from './checks.mjs';
import { select } from './select.mjs';
import { snapshotChecks } from './snapshot-checks.mjs';

async function deploy(ctx, dir, name) {
  const { abi, bytecode, deployedBytecode } = artifact(dir, name);
  const tx = await new ContractFactory(abi, bytecode.object).getDeployTransaction();
  const receipt = await ctx.transact(ctx.roles.admin, null, tx.data, 'deploy.' + name);
  assert.equal(await ctx.provider.getCode(receipt.contractAddress), deployedBytecode.object);
  return new Contract(receipt.contractAddress, abi, ctx.provider);
}

// Use raw eth_call: only an exact 32-byte ABI true counts. Even false must
// return a well-formed word here, so a missing contract cannot pass a negative.
async function check(ctx, verifier, points, signals, ok) {
  const data = verifier.interface.encodeFunctionData('verifyProof', [...points, signals]);
  const result = await ctx.rpc('eth_call', [{ to: verifier.target, data }, 'latest']);
  assert.equal(result, toBeHex(ok ? 1 : 0, 32));
}

async function measure(ctx, verifier, { points, signals }, label) {
  await check(ctx, verifier, points, signals, true);
  const tx = await ctx.send(ctx.roles.delegate, verifier, 'verifyProof', [...points, signals], label);
  assert.equal(tx.logs.length, 0);
  return Number(BigInt(tx.gasUsed));
}

function session(p, holder, override = {}, domainPatch = {}, contextPatch = {}) {
  const domain = { name: 'PrivateContributionAdmission', version: '1', chainId,
    verifyingContract: p.roles.carol.address, ...domainPatch };
  const message = { eventId: id('conference'), benefitId: id('entry'), entranceId: id('north'),
    relayer: p.roles.delegate.address, nonce: toBeHex(1, 16), deadline: 1800000300n, ...override };
  const base = { holder: holder.address, registry: p.h.target, credential: p.sbt.target,
    namespace: ns, policyId: p.policy, ...contextPatch };
  const encoded = encodeSession(base, { domain, message });
  const sig = p.roles.admin.signingKey.sign(encoded.sessionDigest);
  assert.equal(recoverAddress(encoded.sessionDigest, sig), p.roles.admin.address);
  return { ...encoded, deadline: message.deadline, threshold: 2 };
}

async function register(p, bind, report) {
  const { bob, alice } = p.roles;
  const keys = who => fixtureKeys(id('M2/public-fixture/' + who.address),
    { holder: who.address, registry: p.h.target, chainId });
  const kb = keys(bob), ka = keys(alice);
  const bobProof = await bind.prove(binding(kb, session(p, bob).bindingContext));
  const args = [kb.commitment, bobProof.points];
  report.bind = { ms: bobProof.ms, verifyMs: bobProof.verifyMs,
    verifierGas: await measure(p, p.verifier, bobProof, 'bind.verify') };
  const code = await p.provider.getCode(p.verifier.target);
  const alt = await p.deploy('HolderBindingRegistry', [p.hashes.target, p.verifier.target, keccak256(code)]);
  const elsewhere = session(p, bob, {}, {}, { registry: alt.target });
  const contexts = [session(p, alice), elsewhere, session(p, bob, {}, { chainId: chainId + 1n })];
  for (const { bindingContext } of contexts) {
    await check(p, p.verifier, bobProof.points, [kb.commitment, bindingContext], false);
  }
  await check(p, p.verifier, bobProof.points, [ka.commitment, bobProof.signals[1]], false);
  const reject = async (h, who, values, name, reason = 'InvalidProof') => {
    const head = await h.holderHead();
    const data = h.interface.encodeFunctionData('bind', values);
    await assert.rejects(p.provider.call({ from: who.address, to: h.target, data }),
      e => e.data === h.interface.getError(reason).selector);
    await p.send(who, h, 'bind', values, name, undefined, false);
    assert.deepEqual((await h.holderHead()).toArray(), head.toArray());
  };
  await reject(p.h, alice, args, 'X06.03.account');
  await reject(alt, bob, args, 'X06.04.registry');
  // X06.05 is a direct verifier check with a different chain-derived public context.
  await reject(p.h, bob, [ka.commitment, bobProof.points], 'X06.06.commitment');
  assert.equal((await p.h.holderHead())[0], 0n);
  const receipt = await p.send(bob, p.h, 'bind', args, 'X06.01.bind');
  assert.equal(receipt.logs.length, 1);
  assert.equal(p.h.interface.parseLog(receipt.logs[0]).name, 'HolderBound');
  assert.equal((await p.h.holderHead())[0], 1n);
  assert.deepEqual((await p.h.commitmentOf(bob.address)).toArray(), [true, kb.commitment]);
  report.bind.registryGas = Number(BigInt(receipt.gasUsed));
  await reject(p.h, bob, args, 'X06.02.repeat', 'AlreadyBound');
  const aliceProof = await bind.prove(binding(ka, session(p, alice).bindingContext));
  await p.send(alice, p.h, 'bind', [ka.commitment, aliceProof.points], 'bind.alice');
  report.X06 = {
    'X06.01': { testedAt: 'registry', observed: 'HolderBound', receipt: 'X06.01.bind' },
    'X06.02': { testedAt: 'registry', observed: 'AlreadyBound', receipt: 'X06.02.repeat' },
    'X06.03': { testedAt: 'verifier', observed: false, receipt: 'X06.03.account' },
    'X06.04': { testedAt: 'verifier', observed: false, receipt: 'X06.04.registry' },
    'X06.05': { testedAt: 'verifier', observed: false },
    'X06.06': { testedAt: 'verifier', observed: false, receipt: 'X06.06.commitment' },
  };
  return { kb, ka };
}

async function sources(p) {
  const { bob, alice } = p.roles;
  const other = id('community.independent');
  const second = await p.register(other, 'extra.');
  const config = structuredClone(p.config);
  Object.assign(config.source, { namespace: other, policyId: second.policy,
    revocationRegistry: second.r.target.toLowerCase(), namespaceState: second.av.target.toLowerCase() });
  const sync = new StateSync(p.config, p.rpc), right = new StateSync(config, p.rpc);
  const B = row(bob, 2), C = row(bob, 3), E = row(bob, 5);
  for (const [owner, token, records] of [[bob, 1, [row(bob, 1), B, C]],
    [bob, 2, [row(bob, 4), E]], [alice, 3, [row(alice, 6), row(alice, 7)]]]) {
    await p.mint(owner);
    await p.transition(owner, token, 0, undefined, 'init');
    for (const r of records) await p.transition(owner, token, 1, r, 'append');
  }
  await p.transition(bob, 1, 0, undefined, 'extra.init', other);
  for (const n of [8, 9]) await p.transition(bob, 1, 1, row(bob, n), 'extra.append', other);
  await sync.sync();
  await right.sync();
  return { sync, B, C, E, material: sync.material(bob.address, 1n), alice: sync.material(alice.address, 3n),
    token: sync.material(bob.address, 2n), policy: right.material(bob.address, 1n) };
}

async function subjectChecks(admit, keys, data, statement, report) {
  const { material, alice, token, policy } = data;
  const [a, b] = material.records;
  const base = admission(keys.kb, material, [a, b], statement);
  await admit.witness(base);
  for (const [m, k] of [[alice, keys.ka], [token, keys.kb], [policy, keys.kb]]) {
    await admit.witness(admission(k, m, m.records, { ...statement, policyTag: m.records[0].policyTag }));
  }
  const mixed = admission(keys.ka, { ...material, holder: alice.holder }, [a, b], statement);
  await assert.rejects(admit.witness(mixed));
  report.D1 = { 'D1.02': { testedAt: 'circuit', observed: 'witness rejected' } };
  for (const [id, second] of [['D1.03', token.records[1]], ['D1.04', policy.records[1]], ['D1.05', a]]) {
    await assert.rejects(admit.witness(admission(keys.kb, material, [a, second], statement)));
    report.D1[id] = { testedAt: 'circuit', observed: 'witness rejected' };
  }
  report.rejectedWitnesses = await boundaries(admit, keys.kb, material, statement);
}

async function substitutions(p, admit, verifiers, wrong, original, roots, report) {
  const { bob } = p.roles;
  const { points, signals, proof } = original;
  const changed = session(p, bob, { nonce: toBeHex(2, 16) });
  const replacements = [(signals[0] + 1n) % FR, roots.H, roots.A, roots.V,
    session(p, bob, {}, {}, { policyId: id('other-policy') }).policyTag,
    session(p, bob, { benefitId: id('workshop') }).scope, 1n, signals[7] + 1n, changed.sessionDigestField];
  report.X07 = {};
  const reject = async (pts, values, caseId, checkName) => {
    for (const verifier of verifiers) await check(p, verifier, pts, values, false);
    if (caseId) report.X07[caseId] = { check: checkName, testedAt: 'verifier', observed: false };
  };
  for (const [i, next] of replacements.entries()) {
    assert.notEqual(signals[i], next);
    const altered = signals.with(i, next);
    assert.equal(await groth16.verify(admit.vk, altered, proof), false);
    await reject(points, altered, 'X07.0' + (i + 1), SIGNALS.PrivateAdmission[i]);
  }
  await reject(points, signals.with(0, FR), 'X07.10', 'Fr');
  const [a, b, c] = points;
  await reject([a.with(0, FP), b, c], signals, 'X07.11', 'Fp');
  await reject([a, b.map(pair => pair.toReversed()), c], signals, 'X07.12', 'B order');
  await check(p, wrong, points, signals, false);
  report.X07['X07.13'] = { check: 'other VK', testedAt: 'verifier', observed: false };
  // Second valid re-signing changes only nonce, X07.14, independently of X07.09.
  const renewed = session(p, bob, { nonce: toBeHex(3, 16) });
  await reject(points, signals.with(8, renewed.sessionDigestField), 'X07.14', 're-signed nonce');
  for (const t of [0n, 3n]) await reject(points, signals.with(6, t));
  for (const i of [0, 1, 2]) {
    const zero = [0n, 0n];
    await reject(points.with(i, i === 1 ? [zero, zero] : zero), signals);
  }
}

export { deploy, check, measure, session, substitutions };

export async function exercise(ctx, dir, bind, admit, report, compare) {
  const bindingVerifier = await deploy(ctx, dir, 'HolderBindVerifier');
  const reference = await deploy(ctx, dir, 'PrivateAdmissionVerifier');
  const threshold = await deploy(ctx, dir, 'ThresholdVerifier');
  const wrong = await deploy(ctx, dir, 'OtherVerifier');
  const p = await deployProfile(ctx, 3, bindingVerifier);
  const keys = await register(p, bind, report);
  const data = await sources(p);
  const { bob, issuer } = p.roles;
  const sessionAB = session(p, bob);
  const context = { chainId, registry: p.h.target, holder: bob.address };
  const registered = data.material.holder.commitment;
  const restored = restoreFixture(keys.kb.payload, context, registered);
  assert.throws(() => restoreFixture(keys.ka.payload, context, registered), /BindingMismatch/);
  const choose = (sync, statement) => select(sync, bob.address, [2n, 1n], registered, statement);
  assert.deepEqual(choose(data.sync, sessionAB).rows.map(r => r.recordIndex), [0, 1]);
  assert.equal(choose(data.sync, { ...sessionAB, policyTag: 0n }), undefined);
  await subjectChecks(admit, keys, data, sessionAB, report);
  console.log('Binding and subject checks passed. Proving against replayed M1 state.');
  report.proofs = [];
  const prove = async (label, { material, rows }, statement = sessionAB, opening = keys.kb) => {
    const input = admission(opening, material, rows, statement);
    const result = await admit.prove(input);
    const args = [...result.points, result.signals];
    const calldata = reference.interface.encodeFunctionData('verifyProof', args);
    assert.equal(calldata, threshold.interface.encodeFunctionData('verifyProof', args));
    const refGas = await measure(p, reference, result, label + '.reference');
    const optGas = await measure(p, threshold, result, label + '.threshold');
    report.proofs.push({ label, ms: result.ms, verifyMs: result.verifyMs,
      threshold: statement.threshold, refGas, optGas,
      calldataHash: keccak256(calldata), signalHash: keccak256('0x' + calldata.slice(-9 * 64)) });
    console.log(label, result.ms + 'ms', 'gas', refGas, 'vs', optGas);
    return result;
  };
  const ab = await prove('before.AB', choose(data.sync, sessionAB));
  report.D1['D1.01'] = { testedAt: 'verifier', observed: true, receipt: 'before.AB.reference' };
  const ac = await prove('before.AC', { material: data.material,
    rows: [data.material.records[0], data.material.records[2]] });
  assert.deepEqual(ab.signals, ac.signals);
  const before = data.sync.snapshot();
  const revision = (await p.sbt.stateOf(1, ns)).revision;
  await p.send(issuer, p.r, 'revoke', [1, 1, 1, data.B[1]], 'revoke.B');
  const after = await data.sync.sync();
  assert.equal((await p.sbt.stateOf(1, ns)).revision, revision);
  assert.deepEqual(before.H, after.H);
  assert.deepEqual(before.A, after.A);
  assert.notEqual(before.V.root, after.V.root);
  assert.equal(after.V.root, (await p.av.validityHead())[1]);
  const current = data.sync.material(bob.address, 1n);
  assert.equal(current.records.length, 3);
  assert.equal(current.masks.experiences, 2n);
  const roots = { H: (await p.h.holderRootAt(1))[1], A: (await p.av.archiveRootAt(2))[1], V: after.V.root };
  await substitutions(p, admit, [reference, threshold], wrong, ab, roots, report);
  for (const prior of [ab, ac]) {
    for (const verifier of [reference, threshold]) {
      await check(p, verifier, prior.points, prior.signals, true);
      await check(p, verifier, prior.points, prior.signals.with(3, after.V.root), false);
    }
  }
  await assert.rejects(admit.witness(admission(keys.kb, current, current.records.slice(0, 2), sessionAB)));
  const reselect = sync => {
    const selected = choose(sync, sessionAB);
    assert.deepEqual(selected.rows.map(r => r.recordIndex), [0, 2]);
    assert.equal(selected.material.live.tokenId, 1n);
    return selected;
  };
  const refreshed = await prove('after.AB-to-AC', reselect(data.sync));
  const retained = await prove('after.AC-to-AC', reselect(data.sync));
  const fresh = new StateSync(p.config, p.rpc);
  await fresh.sync();
  const first = await prove('after.fresh-AC', reselect(fresh), sessionAB, restored);
  assert.deepEqual(refreshed.signals, ab.signals.with(3, after.V.root));
  assert.deepEqual(refreshed.signals, retained.signals);
  assert.deepEqual(refreshed.signals, first.signals);
  const single = { ...session(p, bob, { benefitId: id('workshop'), nonce: toBeHex(4, 16) }), threshold: 1 };
  const workshop = await prove('workshop.A', choose(data.sync, single), single);
  assert.notEqual(workshop.signals[0], ab.signals[0]);
  for (const verifier of [reference, threshold]) {
    await check(p, verifier, workshop.points, workshop.signals.with(6, 2n), false);
  }
  report.refresh = { beforeBlock: before.block.hash, afterBlock: after.block.hash,
    oldProofAtOldRoot: true, oldProofAtCurrentRoot: false,
    ABWitnessAtCurrentRoot: false, equalPublicSignalsAfterRefresh: true, revision: String(revision),
    oldValidityRoot: String(before.V.root), currentValidityRoot: String(after.V.root) };
  if (compare) {
    await compare({ p, dir, bind, admit, report, data, keys, roots, wrong, reference,
      sessionAB, samples: [ab, ac, refreshed, retained, first, workshop] });
  }
  // Remove C as well. Two separate credentials must never be pooled.
  await p.send(issuer, p.r, 'revoke', [1, 2, 1, data.C[1]], 'revoke.C');
  await data.sync.sync();
  assert.equal(select(data.sync, bob.address, [1n], registered, sessionAB), undefined);
  assert.equal(choose(data.sync, sessionAB).material.live.tokenId, 2n);
  await p.send(issuer, p.r, 'revoke', [2, 1, 1, data.E[1]], 'revoke.other');
  await data.sync.sync();
  assert.equal(choose(data.sync, sessionAB), undefined);
  assert.equal(choose(data.sync, single).material.live.tokenId, 1n);
  report.selection = { coldRestore: true, fallbackToken: true, noPooling: true };
  report.snapshots = await snapshotChecks(p, data.sync, keys.kb, single, admit, async (points, signals) => {
    for (const verifier of [reference, threshold]) await check(p, verifier, points, signals, true);
  });
  console.log('Wallet snapshot and Presentation checks passed.');
  report.receipts = ctx.txs;
}
