import assert from 'node:assert/strict';
import { ns, row } from '../../../wallet/v03/test/local.mjs';
import { hash } from '../codec.mjs';
import { present } from './presentation.mjs';

// Exercise the wallet boundary against real M1 transitions. Only A remains
// usable on token 1 at this point in the runner.
export async function snapshotChecks(p, sync, keys, statement, circuit, verify) {
  const { bob, controller } = p.roles;
  const args = { sync, holder: bob.address, tokenIds: [1n], keys, statement, circuit };
  const never = { prove() { assert.fail('Ineligible request reached the prover'); } };
  const toggle = enabled => p.send(controller, p.sbt, 'setPolicyControls',
    [ns, true, enabled], 'snapshot.uses.' + enabled);
  const start = sync.snapshot();
  const live = sync.material(bob.address, 1n);
  assert.equal(live.live.statusWord & 1n, 1n);
  assert.equal(await present({ ...args, statement: { ...statement, threshold: 2 }, circuit: never }), undefined);

  // The proof is valid but the local snapshot learned that use was disabled
  // before the result was released. No V change is required for this case.
  const duringProof = change => present({ ...args, circuit: {
    async prove(input) {
      const proof = await circuit.prove(input);
      await change();
      await sync.sync();
      return proof;
    },
  } });
  const paused = await duringProof(() => toggle(false));
  assert.equal(paused, undefined);
  const disabled = sync.snapshot();
  assert.equal(disabled.V.root, start.V.root);
  assert.equal(disabled.usesEnabled, false);
  assert.equal(await p.sbt.isUsable(1, ns), false);
  assert.equal(await present({ ...args, circuit: never }), undefined);

  // Active while disabled, then suspended before enabling. The two positive
  // observations are not a valid pair at either checkpoint.
  await p.transition(bob, 1, 3, undefined, 'snapshot.suspend');
  await toggle(true);
  const suspended = await sync.sync();
  assert.equal(suspended.usesEnabled, true);
  assert.notEqual(suspended.V.root, disabled.V.root);
  assert.equal(sync.material(bob.address, 1n).live.statusWord & 1n, 0n);
  assert.equal(await p.sbt.isUsable(1, ns), false);
  assert.equal(await present({ ...args, circuit: never }), undefined);
  const mixed = { snapshot: () => suspended, material: () => live };
  await assert.rejects(present({ ...args, sync: mixed, circuit: never }), /MixedValidityRoot/);

  await p.transition(bob, 1, 4, undefined, 'snapshot.resume');
  const resumed = await sync.sync();
  assert.equal(await p.sbt.isUsable(1, ns), true);
  // A plain append changes A, but keeps the proof's root in the window.
  const extra = row(bob, 10);
  const packet = await duringProof(() => p.transition(bob, 1, 1, extra, 'snapshot.append'));
  const appended = sync.snapshot();
  assert.notEqual(appended.A.root, resumed.A.root);
  assert.equal(appended.V.root, resumed.V.root);
  assert.equal(await p.av.knownArchiveRoot(resumed.A.root), true);
  assert.deepEqual(Object.keys(packet), ['holderRoot', 'archiveRoot', 'validityRoot', 'nullifier', 'proof']);
  assert.deepEqual(Object.keys(packet.proof), ['a', 'b', 'c']);
  const { a, b, c } = packet.proof;
  const { policyTag, scope, threshold, deadline, sessionDigestField } = statement;
  // Reconstruct the public vector independently of the wallet's result.
  const signals = [hash('NULLIFIER', keys.nk.value, scope), resumed.H.root, resumed.A.root,
    resumed.V.root, policyTag, scope, BigInt(threshold), deadline, sessionDigestField];
  assert.deepEqual([packet.nullifier, packet.holderRoot, packet.archiveRoot, packet.validityRoot],
    signals.slice(0, 4));
  await verify([a, b, c], signals);
  // Withdrawing another contribution changes the shared V. Do not release
  // a stale proof even though A still independently satisfies threshold 1.
  const stale = await duringProof(() => p.send(p.roles.issuer, p.r, 'revoke',
    [1, 3, 1, extra[1]], 'snapshot.revokeExtra'));
  assert.notEqual(sync.snapshot().V.root, appended.V.root);
  assert.equal(stale, undefined);
  const fresh = await present(args);
  assert.equal(fresh.nullifier, packet.nullifier);
  assert.equal(fresh.validityRoot, sync.snapshot().V.root);
  assert.equal(fresh.archiveRoot, appended.A.root);
  await verify([fresh.proof.a, fresh.proof.b, fresh.proof.c],
    signals.with(2, appended.A.root).with(3, fresh.validityRoot));
  return { disabled: disabled.block.hash, suspended: suspended.block.hash, resumed: resumed.block.hash,
    insufficientStopped: true, disabledDuringProvingStopped: true, mixedRootsRejected: true,
    appendRetainsProof: true, changedValidityStopsRelease: true, sameNullifierAfterRefresh: true,
    verifiedAfterResume: true, visibleFields: Object.keys(packet) };
}
