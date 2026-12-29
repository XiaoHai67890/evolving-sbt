import assert from 'node:assert/strict';
import { uint } from '../codec.mjs';

const infinite = 1n << 64n;
const expiry = until => until === 0n ? infinite : until;
const byId = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// Operate on one verified M1 snapshot. The caller supplies its local token
// inventory. No token-specific requests, previous selection or prior proof.
export function select(sync, holder, tokenIds, commitment, { policyTag, threshold, deadline }) {
  assert(threshold === 1 || threshold === 2);
  const through = uint(deadline, 64);
  for (const token of tokenIds.toSorted(byId)) {
    const material = sync.material(holder, token);
    if (!material) continue;
    assert.equal(material.holder.commitment, commitment, 'BindingMismatch');
    const word = material.live.statusWord;
    const until = (word >> 1n) & (infinite - 1n);
    if (!(word & 1n) || expiry(until) < through) continue;
    const { superseded, claims, experiences } = material.masks;
    const ordered = material.records.filter(r => {
      const slot = 1n << BigInt(r.recordIndex);
      const experience = 1n << BigInt(r.expOrdinal);
      return r.policyTag === policyTag && r.tokenId === token && r.holder === holder.toLowerCase()
        && expiry(r.recordValidUntil) >= through && !((superseded | claims) & slot)
        && !(experiences & experience);
    }).sort((a, b) => byId(expiry(b.recordValidUntil), expiry(a.recordValidUntil))
      || a.recordIndex - b.recordIndex);
    const seen = new Set();
    const rows = [];
    for (const record of ordered) {
      if (seen.has(record.expOrdinal)) continue;
      seen.add(record.expOrdinal);
      rows.push(record);
      if (rows.length === threshold) {
        if (threshold === 1) rows.push(record);
        return { material, rows };
      }
    }
  }
  return undefined;
}
