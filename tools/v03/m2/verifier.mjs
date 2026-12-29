import assert from 'node:assert/strict';
import { SIGNALS } from '../codec.mjs';

// Generate locally from the pinned snarkjs template. Stop on a template change.
function replaceOnce(source, token, replacement) {
  assert.equal(source.split(token).length, 2, 'Unexpected verifier template: ' + token);
  return source.replace(token, replacement);
}

export function verifier(source, name, specialize = false) {
  source = replaceOnce(source, 'contract Groth16Verifier {', 'contract ' + name + ' {');
  source = replaceOnce(source, '        assembly {', `        // M0 requires canonical Fp coordinates before negating A.
        if (_pA[0] >= q || _pA[1] >= q || (_pA[0] | _pA[1]) == 0
            || _pC[0] >= q || _pC[1] >= q || (_pC[0] | _pC[1]) == 0
            || _pB[0][0] >= q || _pB[0][1] >= q || _pB[1][0] >= q || _pB[1][1] >= q
            || (_pB[0][0] | _pB[0][1] | _pB[1][0] | _pB[1][1]) == 0) return false;
        assembly {`);
  if (!specialize) return source;

  // Only this profile's seventh public value has the exact domain {1, 2}.
  // Calculate the same IC term with one or two ECADD calls. Keep the reference
  // verifier separately and check both on identical calldata in every run.
  assert.equal(SIGNALS.PrivateAdmission[6], 'threshold');
  const token = 'g1_mulAccC(_pVk, IC7x, IC7y, calldataload(add(pubSignals, 192)))';
  return replaceOnce(source, token, `{
                    let t := calldataload(add(pubSignals, 192))
                    if or(iszero(t), gt(t, 2)) { mstore(0, 0) return(0, 32) }
                    let ptr := mload(0x40)
                    mstore(ptr, IC7x)
                    mstore(add(ptr, 32), IC7y)
                    for { } t { t := sub(t, 1) } {
                        mstore(add(ptr, 64), mload(_pVk))
                        mstore(add(ptr, 96), mload(add(_pVk, 32)))
                        let ok := staticcall(sub(gas(), 2000), 6, ptr, 128, _pVk, 64)
                        if iszero(and(ok, eq(returndatasize(), 64))) { mstore(0, 0) return(0, 32) }
                    }
                }`);
}
