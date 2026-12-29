# Implementation milestones

These milestones are an implementation plan, not a claim of ERC acceptance or a schedule commitment.

## v0.1 — Evidence-authorized state evolution

The first reference profile uses a non-transferable credential with independent namespaces and real signed authorizations. It implements the candidate reading and transition interface, exact-predecessor checks, monotonically increasing revisions and policy epochs, explicit lifecycle permissions, bounded accepted history, linked corrections, and stable experience identifiers for accounting.

The acceptance criterion is a reproducible local example and meaningful rejection tests. A reviewer should be able to establish why a transition was accepted and why a competing, unauthorized, stale, duplicate, or malformed transition is rejected.

The implementation is transparent. All submitted data and state are observable. The selected issuer is trusted to recognize experiences; arbitrary on-chain history is not independently verified.

## v0.2 — Current qualification and application consumption

The signed growth profile now has an [issuer-operated registry](../src/ContributionRevocationRegistry.sol) and a [public qualification and redemption contract](../src/ContributionAdmission.sol). The registry supports claim-only delegates and issuer-only withdrawal of an entire experience. An activity reads the registry at redemption even if the holder has never updated the SBT after withdrawal.

All entrances for the same benefit share one deployment. The holder's account and event benefit identify the entitlement throughout SBT updates, credential replacement and regenerated sessions. Account migration requires a separate recovery design.

The [A/B walkthrough](../script/DemoV02.s.sol) demonstrates external withdrawal after capacity exhaustion, a rejected stale preview and one admission across two entrances. The [acceptance tests](../test/ContributionAdmission.t.sol) also cover expiry, disabled use and replay. The [profile design](v0.2-revocation-and-admission.zh-CN.md) records the measured qualification and redemption costs.

## v0.3 — Private presentations

The [M0 candidate](../spec/v03/README.md) defines an optional, independently versioned profile with a deployment schema, historical and current root rules, public signal order, recovery semantics and reproducible vectors. The [acceptance matrix](../spec/v03/acceptance.md) separates offline checks from end-to-end evidence. The ERC core remains unchanged.

| Phase | Deliverable | Acceptance boundary |
|---|---|---|
| M0 | Encoding and interoperability candidate | Reproduce the vectors with `make v03-vectors` and review the same manifest across components. |
| M1 | [Transactional state synchronization](v0.3-m1-state.zh-CN.md) | Run `make v03-state` to rebuild all three trees and check permissions, revocation, rollback, capacity and transaction costs. |
| M2 | [Holder binding and private admission proofs](v0.3-m2-proofs.zh-CN.md) | Use `make v03-proofs` for local proof checks and `make v03-compare` for [direct verifier benchmarks](v0.3-m2-comparison.zh-CN.md). |
| M3 | Two simulated entrances | Run the six scenarios with actual proofs, shared consumption and receipt checks. |
| M4 | Mobile scanning | Measure proving, refresh, transaction cost, confirmation and recovery on real devices. |

The [proposed M2-00 evaluation](https://ethereum-magicians.org/t/erc-8498-namespaced-state-transitions-for-sbts/30361/15) covers proof system selection and compatibility. Keep the Groth16/BN254 experiment as a functional and historical cost reference only. Future implementations should preserve the holder and eligibility checks and rerun the private reselection comparison.

M1 uses a test fixture for binding and an in-memory public event journal. The M2 runner injects a real verifier into a separate local deployment and builds witnesses from M1 replay. The caller must still enforce the current validity root, allowed historical roots, session and policy at execution time. M3 will make these checks part of the same transaction as redemption.

Future milestones must use those synchronized states for private selection, witness refresh and redemption. Measure which identifiers, events, timing, and application interactions remain linkable.

Acceptance requires positive and negative proof tests plus measured proving and verification costs. A mock verifier or a public hash does not satisfy this milestone.

## Later work

- Protocol adapters for particular authenticated sources, including their attribution rules and action boundaries.
- Cross-chain finality and source-authentication policies.
- Policy migration preserving history, current status, deduplication, revocation dependencies, and stable subject bindings.
- Scalable accumulators and authenticated record-status structures replacing the 32-record public-history bound, with continuity proofs for accepted records and accounting.
- Recovery through stable smart-account control, including invalidation of pending authorizations.
- Additional independent implementations and shared test vectors.
- Incorporate interoperability feedback and independent implementation results into the [ERC-8498 draft](https://github.com/ethereum/ERCs/pull/2171).

Each addition should preserve the distinction between core interoperability, a particular verification profile, and an application's eligibility policy.
