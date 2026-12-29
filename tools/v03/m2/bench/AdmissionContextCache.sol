// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice Optional per-verifying-key preparation of the three event constants.
/// @dev Each derived verifier supplies its own IC points. Callers supply scalars only.
abstract contract AdmissionContextCache {
    uint256 private constant LIMIT = 1 << 248;

    struct PreparedPoint {
        uint256 xPlusOne;
        uint256 y;
    }

    mapping(bytes32 => PreparedPoint) private _contexts;

    error InvalidContext();
    error UnavailablePrecompile();

    /// @dev IC[0], IC[5], IC[6], IC[7] from this concrete verification key.
    function _contextBases() internal pure virtual returns (uint256[2][4] memory);

    function _preparedContext(uint256 policy, uint256 scope, uint256 threshold)
        internal
        view
        returns (uint256, uint256)
    {
        PreparedPoint storage entry = _contexts[keccak256(abi.encode(policy, scope, threshold))];
        return (entry.xPlusOne, entry.y);
    }

    function prepareAdmissionContext(uint256 policy, uint256 scope, uint256 threshold) external {
        if (policy >= LIMIT || scope >= LIMIT || threshold < 1 || threshold > 2) {
            revert InvalidContext();
        }
        PreparedPoint storage entry = _contexts[keccak256(abi.encode(policy, scope, threshold))];
        if (entry.xPlusOne != 0) return;

        uint256[2][4] memory bases = _contextBases();
        uint256[3] memory scalars = [policy, scope, threshold];
        uint256[2] memory sum = bases[0];
        for (uint256 i; i < scalars.length; ++i) {
            (bool multOK, bytes memory product) = address(7).staticcall(abi.encode(bases[i + 1], scalars[i]));
            if (!multOK || product.length != 64) revert UnavailablePrecompile();
            (bool addOK, bytes memory next) = address(6).staticcall(bytes.concat(abi.encode(sum), product));
            if (!addOK || next.length != 64) revert UnavailablePrecompile();
            sum = abi.decode(next, (uint256[2]));
        }
        // The affine identity (0,0) is a valid result and differs from an absent cache entry.
        entry.xPlusOne = sum[0] + 1;
        entry.y = sum[1];
    }
}
