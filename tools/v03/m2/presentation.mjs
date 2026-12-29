import assert from 'node:assert/strict';
import { hash, inWindow } from '../codec.mjs';
import { open } from '../tree.mjs';
import { select } from './select.mjs';
import { admission } from './witness.mjs';

// The caller supplies an authenticated session and policy, a verified M1
// StateSync, and the local PrivateAdmission circuit from witness.mjs.
// No RPC by holder/token. An unavailable qualification stays local.
export async function present({ sync, holder, tokenIds, keys, statement, circuit }) {
  const snapshot = sync.snapshot();
  if (!snapshot.usesEnabled) return undefined;
  const commitment = hash('COMMIT', keys.nk.value, keys.trap.value);
  const selection = select(sync, holder, tokenIds, commitment, statement);
  if (!selection) return undefined;
  const { material, rows } = selection;
  const { holder: binding, live } = material;
  assert.equal(binding.holder, holder.toLowerCase(), 'WrongHolder');
  assert.equal(open('H', binding, binding.path), snapshot.H.root, 'MixedHolderRoot');
  assert.equal(open('V', live, live.path), snapshot.V.root, 'MixedValidityRoot');
  for (const row of rows) {
    assert.equal(row.tokenId, live.tokenId, 'WrongToken');
    assert.equal(open('A', row, row.path), snapshot.A.root, 'MixedArchiveRoot');
  }

  // prove() compares all nine signals and verifies the proof locally.
  const input = admission(keys, material, rows, statement);
  const { points: [a, b, c], signals: [nullifier, holderRoot, archiveRoot, validityRoot] } =
    await circuit.prove(input);
  // Another local sync may have completed during proving. Never splice a
  // newer policy into a discarded snapshot. Ordinary H/A appends are allowed.
  const latest = sync.snapshot();
  if (!latest.usesEnabled || latest.V.root !== validityRoot ||
      latest.block.number < snapshot.block.number ||
      sync.checkpoint(snapshot.block.number).block.hash !== snapshot.block.hash ||
      !inWindow('H', snapshot.H.seq, latest.H.seq) ||
      !inWindow('A', snapshot.A.seq, latest.A.seq)) return undefined;

  // Only the M0 Presentation struct crosses the wallet boundary. The gate
  // still authenticates the session and rechecks current state at execution.
  return { holderRoot, archiveRoot, validityRoot, nullifier, proof: { a, b, c } };
}
