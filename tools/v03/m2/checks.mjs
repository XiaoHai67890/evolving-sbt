import assert from 'node:assert/strict';
import { SIGNALS, FR } from '../codec.mjs';
import { SparseTree } from '../tree.mjs';
import { json } from './setup.mjs';
import { binding, admission, expected } from './witness.mjs';

const flatten = ({ row, path }) => ({ ...row, path });
export async function vectors(bind, admit) {
  const { entries } = json('vectors/v03/keys.json');
  for (const keys of entries) {
    const input = binding(keys, keys.signals[1]);
    assert.deepEqual(await bind.witness(input), keys.signals.map(BigInt));
  }
  const sample = binding(entries[0], entries[0].signals[1]);
  for (const key of ['nk', 'trapdoor', 'bindingContext']) {
    await assert.rejects(bind.witness({ ...sample, [key]: 1n << 248n }));
    if (key !== 'bindingContext') await assert.rejects(bind.witness({ ...sample, [key]: 0n }));
  }
  await assert.rejects(bind.witness({ ...sample, nk: FR + sample.nk }), /Fr/);
  const { holders, scenarios, views } = json('vectors/v03/admission.json');
  for (const view of views) {
    const state = scenarios.find(s => s.name === view.scenario);
    const rows = view.slots.map(index => flatten(state.archived.find(r => r.path.index === index)));
    const statement = Object.fromEntries(SIGNALS.PrivateAdmission.map((name, i) => [name, view.signals[i]]));
    const input = admission(entries[0], { holder: flatten(holders[0]), live: flatten(state[view.phase]) },
      rows, statement);
    assert.deepEqual(await admit.witness(input), view.signals.map(BigInt), view.name);
  }
  console.log('M0 WASM match:', entries.length, 'bindings and', views.length, 'admissions');
  return { bindings: entries.length, admissions: views.length };
}

// Rebuild the roots for negative fixtures so a rejection cannot be caused
// merely by a stale Merkle path. Each family starts from a valid opening.
export async function boundaries(admit, keys, material, session) {
  const deadline = session.deadline;
  const good = { ...session, threshold: 2 };
  const rows = material.records.slice(0, 2);
  const build = (records = rows, word = 1n) => {
    const a = new SparseTree('A'), v = new SparseTree('V');
    const live = { tokenId: 1n, statusWord: word };
    v.put(0, live);
    records.forEach((r, i) => a.put(i, r));
    return admission(keys, { holder: material.holder, live: { ...live, path: v.path(0) } },
      records.map((r, i) => ({ ...r, path: a.path(i) })), good);
  };
  const valid = async input => assert.deepEqual(await admit.witness(input), expected('PrivateAdmission', input));
  await valid(build());
  await valid(build(rows.map(r => ({ ...r, recordValidUntil: deadline })), 1n | (deadline << 1n)));
  const invalid = [];
  const reject = async (label, input) => {
    await assert.rejects(admit.witness(input), label);
    invalid.push(label);
  };
  await reject('inactive', build(rows, 0n));
  await reject('namespace expired', build(rows, 1n | ((deadline - 1n) << 1n)));
  for (const slot of [0, 1]) {
    const expired = rows.with(slot, { ...rows[slot], recordValidUntil: deadline - 1n });
    await reject('expired slot ' + slot, build(expired));
    for (const offset of [65, 97, 129]) {
      await reject('mask bit ' + (offset + slot), build(rows, 1n | (1n << BigInt(offset + slot))));
    }
  }
  await reject('two versions of one experience', build([rows[0], { ...rows[1], expOrdinal: 0 }]));
  await reject('single threshold with different openings', { ...build(), threshold: 1 });
  for (const threshold of [0, 3]) await reject('threshold ' + threshold, { ...build(), threshold });
  await reject('digest exceeds 248 bits', { ...build(), sessionDigestField: 1n << 248n });
  await reject('reversed branch', { ...build(), holderIndex: material.holder.path.index ^ 1 });
  await valid(build());
  return invalid;
}
