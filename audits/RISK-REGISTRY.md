# Algo Safe — Risk Registry

**Purpose**: a living catalogue of security, operational, and economic risks relevant to the `AlgoSafe` smart account contract and its supporting library/deployment. Unlike an audit report (a point-in-time snapshot), this registry persists across audits: entries are added, re-scored, and closed as the contract, its usage, and the surrounding threat landscape evolve.

**Maintained by**: every audit performed per `AI-AUDIT-INSTRUCTIONS.md` MUST review and update this file — see that document's "Risk Registry Maintenance" section for the required process.

**Last updated**: 2026-12-24 (remediation of the 2026-12-23 audit)
**Reviewed against**: commit `79db55d233f73669a54174eaa0fb1ee2bd1934db`, contract **v3.4.0** (committed; approval hash `5b99b7491bc8448245d5eb83f1f80558c3b20141dcad958f87f2819441af526e`, 7,171/8,192 bytes, CI size gate green). 138/138 tests pass on LocalNet across 6 files. See [2026-12-23 audit](./2026-12-23-audit-report-ai-claude-opus-5-6.md).
**Current contract**: **v3.7.0** (approval hash `bc204fa9250243b996cf08373335d1f8976563347fa94cc821069ba7966c9e11`, 7,222 bytes, CI size gate green). 148/148 tests pass on LocalNet. The changes since v3.4.0 were reviewed in their pull requests, not in a new audit.

---

## How to read this registry

Each risk has:

- **Category** — one of: `Access Control`, `State Machine`, `Governance`, `Economic`, `Key Management`, `Protocol/AVM`, `Cryptographic`, `Integration/Client`, `Upgrade/Migration`, `Availability`, `Supply Chain`, `Regulatory`.
- **Severity if realized** — impact using the same Critical/High/Medium/Low scale as audit findings, assuming the risk materializes with no further mitigation.
- **5-Year Probability** — this auditor's estimate of the probability the risk actually manifests as a realized incident (not merely "is theoretically possible") against a **deployed, funded** Algo Safe instance, over a 5-year horizon (2026–2031), given the mitigations in place **today**. These are professional judgment calls calibrated against: (a) whether a concrete code-level finding currently exists for this risk (raises probability), (b) historical base rates for this risk class across the broader smart-contract/multisig industry, (c) how much the risk depends on factors outside the contract's control (operational/human factors score higher, since code fixes can't fully close them). They are estimates for portfolio-level prioritization, not guarantees.
- **Residual Risk** — qualitative combination of severity and probability, used for sorting/prioritization: `Critical`, `High`, `Medium`, `Low`.
- **Status** — `Open`, `Partially Mitigated`, `Mitigated`, `Accepted`, `Monitoring`, `N/A (protocol-enforced)`.
- **Related Finding** — cross-reference to a specific audit finding ID where one exists.

Probabilities are independent per-risk estimates (not mutually exclusive outcomes), so they are not expected to sum to 100%.

---

## Summary Table

| ID | Risk | Category | Severity | 5-Yr Probability | Residual Risk | Status |
|---|---|---|---|---|---|---|
| R-01 | Multi-chunk proposal bait-and-switch (approval not bound to content) | Access Control | High | **<1%** | Low | **Mitigated** ([H-01]) |
| R-02 | Signer private key compromise (phishing, malware, device theft) | Key Management | Critical | **35%** | Critical | Partially Mitigated |
| R-03 | Malicious or coerced insider signer proposes harmful transaction | Governance | High | **10%** | High | Partially Mitigated |
| R-04 | Threshold misconfiguration by safe owners (e.g. 1-of-N default left unchanged) | Governance | High | **20%** | High | Accepted (operational) |
| R-05 | Governance lockout (no group retains admin privilege) | Governance | Critical | **2%** | Medium | Mitigated |
| R-06 | `activePrivGroupCount` desync via bootstrap-path mixing | State Machine | Medium | **<1%** | Low | **Mitigated** ([M-03]) |
| R-07 | No functional emergency-pause capability | Availability/Governance | Medium | **3%** | Low | **Mitigated** ([M-01]) |
| R-08 | Aggregate multi-chunk transaction count exceeds AVM group-size limit | Availability | Medium | **<1%** | Low | **Mitigated** ([M-02]) |
| R-09 | Spending-limit bypass via close-out sweep miscounting | Economic | High | **<1%** | Low | **Mitigated** — inflow variant closed in v3.5.0 ([H-01 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-10 | Spending-limit bypass via multi-proposal/period-boundary timing | Economic | Medium | **5%** | Medium | Partially Mitigated |
| R-11 | Double-execution / replay of an executed proposal | State Machine | Critical | **<1%** | Low | Mitigated |
| R-12 | Box-key collision (proposal/payload/member/approval) | State Machine | Critical | **<1%** | Low | Mitigated |
| R-13 | Cooldown-arithmetic overflow permanently freezing a group | State Machine | High | **<1%** | Low | Mitigated |
| R-14 | Reentrancy via self-referencing or chained app calls | Access Control | Critical | **<1%** | Low | N/A (protocol-enforced) |
| R-15 | Self-appId call reaches execution without a contract-level guard | Access Control | Low | **<1%** | Low | **Mitigated** ([L-01]) |
| R-16 | Malformed/adversarial ARC4 payload bytes mis-decoded | Access Control | Medium | **4%** | Low | Monitoring |
| R-17 | Rekey action misused to hand safe control to an unintended address | Governance | Critical | **6%** | High | Partially Mitigated |
| R-18 | `ACT_APPL` grant enables unreviewed arbitrary external contract call | Governance | High | **10%** | Medium | Monitoring ([I-02]) |
| R-19 | Migration to a compromised or buggy successor contract version | Upgrade/Migration | Critical | **5%** | High | Partially Mitigated |
| R-20 | Incomplete migration leaves dual-custody exposure window | Upgrade/Migration | Medium | **8%** | Medium | **Partially Mitigated** (see R-56, R-57) |
| R-21 | ABI/constant drift between contract and off-chain library | Integration/Client | High | **4%** | Medium | Mitigated (verify per release) |
| R-22 | Frontend misrepresents proposal content before signing | Integration/Client | High | **15%** | High | Open (frontend, out of contract scope) |
| R-23 | Client fails to detect deployed contract version, uses wrong ABI | Integration/Client | Medium | **5%** | Low | Mitigated |
| R-24 | Box MBR under-funding causes inconsistent partial state | Availability | Medium | **6%** | Low | Mitigated (atomic failure) |
| R-25 | Approval-program size exceeds 8,192-byte ceiling in a future change | Availability | Medium | **15%** | Low | **Mitigated** — v3.0.0 size-reduction pass + CI size gate at 7,800 bytes ([C-01]); v3.4.0 at 7,171/8,192 (1,021 bytes free) |
| R-26 | Algorand consensus parameter changes invalidate hard-coded resource limits | Protocol/AVM | Medium | **25%** | Medium | Monitoring — account limit raised to 8 in v3.7.0 ([I-01 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-27 | PuyaTs/compiler miscompilation producing incorrect bytecode | Supply Chain | Critical | **2%** | Medium | Accepted (industry-wide) |
| R-28 | `algosdk`/`algokit-utils` dependency vulnerability | Supply Chain | Medium | **10%** | Low | Monitoring |
| R-29 | ed25519 signature forgery via classical cryptanalysis | Cryptographic | Critical | **<1%** | Low | Accepted (industry-wide) |
| R-30 | Cryptographically-relevant quantum computer breaks ed25519 signer keys | Cryptographic | Critical | **<1%** (within 5 yrs) | Low | Monitoring (architecture anticipates it) |
| R-31 | Algorand block-timestamp manipulation games spend-limit period rollover | Economic | Low | **3%** | Low | Accepted (protocol-bounded) |
| R-32 | Regulatory/custody classification risk for operators of Algo Safe instances | Regulatory | Medium | **20%** | Medium | Monitoring |
| R-33 | Project documentation (`CLAUDE.md`/`PRODUCT-DESCRIPTION.md`) lags behind shipped breaking ABI changes | Integration/Client | Medium | **12%** | Medium | **Partially Mitigated** — v3.0.0/v3.1.0 doc gap closed; structural recurrence risk remains pending a CI doc-sync check ([M-02 Fable-5](./2026-07-12-audit-report-ai-claude-fable-5.md)) |
| R-34 | Off-chain keyreg mapping misclassifies a standard "go offline" registration as online | Integration/Client | Low | **<1%** | Low | **Mitigated** ([L-02 v2](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#l-02-this-report-off-chain-algosdktxntosafetxn-misclassifies-a-standard-go-offline-key-registration-as-online)) |
| R-35 | Custodian group dissolution orphans member boxes (permanent MBR loss) | Availability | Medium | **<1%** | Low | **Mitigated** — dissolution deletes the last member box; extra members must be removed first ([M-01]) |
| R-36 | Proposal boxes for dissolved custodian groups cannot be pruned (permanent MBR loss) | Availability | Medium | **<1%** | Low | **Mitigated** — `pruneProposal` membership check waived once the group box is gone ([M-02]) |
| R-37 | `ADM_CHANGE_THRESHOLD` allows threshold=0 (no lower bound validation) | Governance | Low | **<1%** | Low | **Mitigated** — lower-bound asserts added in both governed paths ([L-01]) |
| R-38 | Custodian guard containment excludes `ACT_APPL`/`ACT_ACFG` value movement | Governance/Economic | High | **<1%** | Low | **Mitigated** — v3.1.0 restricts custodian actions to pay/axfer; re-verified at the committed code 2026-07-16 ([M-01 Fable-5](./2026-07-12-audit-report-ai-claude-fable-5.md)) |
| R-39 | Validator library pinning/deployment surface (wrong or unregistered validator at safe creation) | Upgrade/Migration | Medium | **2%** | Low | Partially Mitigated (hash pin on-chain + pin-rejection e2e test committed in v3.1.0; `VALIDATOR_DEPLOYMENTS` registry still unpopulated) |
| R-40 | Residual zero-address input gaps in governed admin paths (`_createGroup`, `ADM_ADD_REKEYED_ADDR`) | State Machine | Low | **<1%** | Low | **Mitigated** — v3.1.0 zero-address asserts + migration-builder throw; re-verified at the committed code 2026-07-16 ([L-01/L-02 Fable-5](./2026-07-12-audit-report-ai-claude-fable-5.md)) |
| R-41 | Terminal proposals with far-future expiry can never be pruned (permanent MBR loss; `FAR_EXPIRY` is the documented default) | Availability | Medium | **<1%** | Low | **Mitigated** — executed and cancelled proposals prunable immediately (v3.4.0) ([M-01 2026-07-16](./2026-07-16-audit-report-ai-claude-fable-5.md), [H-01 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md)) |
| R-42 | Custodian 0-amount transfers bypass guard gating (ungoverned ASA opt-ins / MBR-lock griefing) | Governance/Economic | Low | **<1%** | Low | Mitigated ([L-01 2026-07-16](./2026-07-16-audit-report-ai-claude-fable-5.md)) |
| R-43 | Box-enumeration helpers cap at 10,000 boxes; approval-box growth eventually breaks migration/UI enumeration | Integration/Client | Medium | **3%** | Low | Partially Mitigated ([L-02 2026-07-16](./2026-07-16-audit-report-ai-claude-fable-5.md)) |
| R-44 | Any single group member can cancel any pending/READY proposal (minority veto; can block removal of a hostile signer) | Governance/Availability | Medium | **<1%** | Low | **Mitigated** (v3.3.0, re-verified at the committed code 2026-10-15) ([M-01 2026-10-14](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)) |
| R-45 | Admin-change input validation gaps (`ADM_SET_POLICY`/`ADM_SET_PRIVILEGES` bitmasks unbounded; unknown `changeType` acts as pause) | State Machine | Low | **<1%** | Low | **Mitigated** (v3.3.0, re-verified 2026-10-15) ([L-01/I-01 2026-10-14](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)) |
| R-46 | `algosdkTxnsToSafeTxnGroup` silently drops unrepresentable fields (asset clawback `assetSender`) | Integration/Client | Low | **<1%** | Low | **Mitigated** (v3.3.0, re-verified 2026-10-15) ([L-02 2026-10-14](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)) |
| R-47 | ARC-56 "verified" app-call display rests on an unauthenticated registry, a 4-byte selector and a mutable `:latest` image | Integration/Client | Medium | **6%** | Medium | **Partially Mitigated** (v3.3.0 spec-bytecode binding committed; image digest pin pending) ([L-04 2026-10-14](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)) |
| R-48 | ARC-56 decoder mishandles the ARC-4 15-argument packing boundary (wrong value under a "verified" banner) | Integration/Client | Low | **<1%** | Low | **Mitigated** (v3.3.0, re-verified 2026-10-15) ([L-03 2026-10-14](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)) |
| R-49 | Any single member (even zero-privilege/zero-action) permanently locks the safe's spendable ALGO in unprunable box MBR (never-expiring proposal + cancelled-prune gate + proposer-only cancel) | Economic/Availability | High | **<1%** | Low | **Mitigated** (v3.4.0; approval boxes and proposer-funded MBR remain follow-ups) ([H-01 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md), PoC confirmed) |
| R-50 | Live proposals of a dissolved custodian group can never be cancelled by anyone but the proposer (never terminal → never prunable) | Availability | Low | **<1%** | Low | **Mitigated** (v3.4.0) ([M-01 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md)) |
| R-51 | `bootstrapGroup` accepts an undefined `groupType`, creating a group whose privileges can never be changed and that migration tooling replicates | State Machine | Low | **<1%** | Low | **Mitigated** (v3.4.0) ([L-01 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md), PoC confirmed) |
| R-52 | Frontend renders an asset *destroy* (reconfigure with all-zero roles) as "Reconfigure asset" | Integration/Client | Medium | **2%** | Low | **Mitigated** (frontend, v3.4.0 branch) ([L-02 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md)) |
| R-53 | Staged keyreg inner transactions always carry fee 0, so a safe can never become incentive-eligible for staking payouts | Economic | Low | **15%** | Low | Open — product gap ([I-01 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md)) |
| R-54 | Generated artifacts (`arc32`/`arc56`/client) depend on checkout line endings; rebuilds dirty the tree and break "artifacts up to date" checks | Supply Chain | Low | **<1%** | Low | **Closed** — withdrawn: `.gitattributes` already forces LF; the diff came from CRLF text in previously committed descriptions ([I-02 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md)) |
| R-55 | App-call inflow plus close-out in one proposal bypasses spending limits (`ACT_APPL` + `ACT_AXFER`/`ACT_PAY` groups) | Economic | High | **<1%** | Low | **Mitigated** (v3.5.0) ([H-01 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-56 | A second upgrade leaves the original treasury address rekeyed to a safe that can no longer act (frozen, recoverable) | Upgrade/Migration | Medium | **2%** | Low | **Mitigated** off-chain; safes already upgraded once must still register the first address ([M-01 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-57 | Frontend registry form cannot add or remove rekeyed addresses on v2.0.0+ safes | Integration/Client | Low | **<1%** | Low | **Mitigated** ([L-01 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-58 | Reactivating a group revives its old approved proposals | State Machine | Low | **<1%** | Low | **Mitigated** (v3.6.0/v3.6.1) ([L-02 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-59 | x402 client only supports a pre-audit contract version and overpays fees | Integration/Client | Low | **3%** | Low | **Partially Mitigated** — not tested outside LocalNet ([L-03 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |
| R-60 | Upgrade omits custodian asset guards and renumbers groups | Upgrade/Migration | Low | **8%** | Low | **Partially Mitigated** — listed on the upgrade page; guards are still set by hand ([L-04 2026-12-23](./2026-12-23-audit-report-ai-claude-opus-5-6.md)) |

---

## Detailed Entries

### R-01 — Multi-Chunk Proposal Bait-and-Switch

**Category**: Access Control · **Severity**: High · **5-Yr Probability**: <1% (was 12%) · **Residual Risk**: Low (was High) · **Status**: Mitigated (2026-07-07)
**Related Finding**: [H-01](./2026-07-07-audit-report-ai-claude-sonnet-5.md#h-01-multi-chunk-proposal-content-can-be-bait-and-switched-between-an-approvers-decision-and-its-on-chain-confirmation)

`approveProposal` authorizes a proposal ID, not a commitment to specific payload content; a proposer can rewrite not-yet-independently-approved chunks (slots 2–6) in the window before a second signer's approval confirms.

**Why 12% originally**: requires both a multi-chunk proposal (a minority of real-world usage, since most transaction groups fit in one ~2 KB chunk) and an adversarial/compromised proposer. Multisig insider/compromise incidents are a real and recurring category industry-wide, but the multi-chunk precondition meaningfully narrows applicability. Probability would rise significantly (toward R-03/R-04 levels) if multi-chunk proposals become a common pattern for a given deployment (e.g. safes that regularly batch large payrolls).

**Why <1% now**: `approveProposal` requires a caller-supplied `expectedPayloadVersion` that must match the proposal's live `payloadVersion` (bumped on every `appendTransactionGroupPayload` write); a payload swap between review and confirmation now causes the stale approval to revert rather than silently apply. Residual probability reflects only the chance of an undiscovered gap in this fix, not the original attack path, which is closed. Regression-tested (`contract.e2e.spec.ts`, "H-01 regression").

**Mitigation path**: fixed in `contract.algo.ts` v1.7.0, committed to `main` at `4cdbbe5` and independently re-verified against the live code and its regression test by the [2026-07-07-v2 audit](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#h-01-prior-report--multi-chunk-proposal-bait-and-switch--confirmed-fixed). No further action pending.

---

### R-02 — Signer Private Key Compromise

**Category**: Key Management · **Severity**: Critical · **5-Yr Probability**: 35% · **Residual Risk**: Critical · **Status**: Partially Mitigated

Phishing, malware, malicious browser extensions, or device theft compromising an individual signer's key remains the single most common root cause of real-world multisig fund loss (consistently the dominant category in industry incident post-mortems for threshold-custody systems generally, independent of the specific contract's code quality).

**Why 35%**: this is a human/operational risk that no amount of contract-code correctness eliminates; over a 5-year horizon across any reasonably active set of signers, at least one phishing/malware attempt succeeding against at least one signer somewhere is a high-probability event industry-wide. The contract's M-of-N design is the primary mitigation (a single compromised key cannot act alone above a threshold >1) — probability of an *individual key* being compromised is high; probability of that compromise resulting in *fund loss* is much lower and scales inversely with the group's threshold and N.

**Mitigation path**: this is inherently a defense-in-depth, not a code, problem. Recommend: strongly discourage 1-of-1/1-of-N groups for anything beyond bootstrap (see R-04); document hardware-wallet/multisig-signer best practices; consider `accountType` 2 (multisig) and future 4/5 (agent/quantum) signer types as tools operators can use to raise the bar per-signer.

**2026-10-15 note**: the "cannot act alone above a threshold > 1" mitigation holds for spending and, since v3.3.0, for blocking (R-44 closed), but **not** for storage griefing: a single compromised key in *any* group, including a zero-privilege agent group, can irreversibly lock the safe's spendable ALGO (R-49). Probability unchanged at 35%; the consequence set of a single-key compromise has widened.

---

### R-03 — Malicious or Coerced Insider Signer

**Category**: Governance · **Severity**: High · **5-Yr Probability**: 10% · **Residual Risk**: High · **Status**: Partially Mitigated

A legitimate signer, acting maliciously (insider threat) or under coercion, proposes and/or approves a transaction group that harms the safe (e.g. self-dealing, coerced transfer).

**Why 10%**: bounded by the M-of-N threshold requiring collusion or coercion of multiple independent signers for anything above a 1-of-N group; single-signer insider risk is fully contained by threshold design for properly-configured groups. Probability reflects the residual case of either low-threshold groups (see R-04) or successful multi-signer collusion/coercion, both less common than single-key compromise (R-02) but not negligible over 5 years for higher-value safes that become attractive coercion targets.

**Mitigation path**: operational (background checks, threshold selection, geographic/organizational diversity of signers), not a contract fix.

**2026-10-15 note**: a malicious insider no longer needs collusion to cause irreversible economic harm — see R-49 (one member, ~7 transactions, permanent lock of the safe's free ALGO). Probability unchanged at 10% here; the single-actor path is scored under R-49.

---

### R-04 — Threshold Misconfiguration

**Category**: Governance · **Severity**: High · **5-Yr Probability**: 20% · **Residual Risk**: High · **Status**: Accepted (operational)

Safe owners leave the genesis 1-of-1 `bootstrap()` group as the sole admin group indefinitely, or otherwise configure a threshold that doesn't match their actual trust/coordination requirements (too low, defeating the purpose of a smart account; too high, risking self-lockout via signer unavailability).

**Why 20%**: this is a common, well-documented failure mode across the entire multisig/smart-account industry (Gnosis Safe post-mortems repeatedly cite un-hardened default configurations). The contract correctly makes `bootstrap()`'s output a 1-of-1 group by design (a deliberate, documented genesis step, not a defect) — the risk is entirely in operators failing to follow through with hardening it via governance before meaningful funds arrive.

**Mitigation path**: product/UX-level nudges (the frontend should strongly prompt/require threshold hardening before large deposits); this is explicitly out of the contract's own trust boundary to enforce, since the contract cannot know a safe's intended value-at-risk.

---

### R-05 — Governance Lockout

**Category**: Governance · **Severity**: Critical · **5-Yr Probability**: 2% · **Residual Risk**: Medium · **Status**: Mitigated

No group retains `PRIV_GROUP`, permanently freezing the non-upgradable contract's governance.

**Why 2%**: `activePrivGroupCount` and `_wouldRemoveLastGroupAdmin` are verified sound in the governed path (audit §7). Non-zero probability remains only via the R-06 bootstrap-mixing edge case (self-inflicted, creator-only, pre-funding) or an as-yet-undiscovered logic gap; both are low-likelihood given the depth of existing test coverage (`M-01 lockout guard` tests) and this audit's independent confirmation.

**Mitigation path**: fix R-06; otherwise continue regression-testing this invariant on every future admin-change addition.

---

### R-06 — `activePrivGroupCount` Desync via Bootstrap-Path Mixing

**Category**: State Machine · **Severity**: Medium · **5-Yr Probability**: <1% (was 8%) · **Residual Risk**: Low (was Medium) · **Status**: Mitigated (2026-07-07)
**Related Finding**: [M-03](./2026-07-07-audit-report-ai-claude-sonnet-5.md#m-03-mixing-bootstrap-and-bootstrapgroup-desyncs-activeprivgroupcount)

**Why 8% originally**: requires a creator to call both bootstrap paths on the same safe — an atypical but plausible mistake, especially as the migration tooling (`deployClonedSafe`, which exclusively uses `bootstrapGroup`) becomes a common way to create new safes; a creator manually mixing in a `bootstrap()` call afterward for any reason (e.g. scripting error, copy-pasted deployment code) is the realistic trigger.

**Why <1% now**: `bootstrap()` now asserts `groupCount === 0` before proceeding, making the previously-silent mixing an explicit, immediate on-chain rejection instead of a state-consistency bug. Regression-tested. Also directly improves R-05's confidence (governance lockout), since this was R-05's only identified non-zero-probability path.

**Mitigation path**: fixed in `contract.algo.ts` v1.7.0, committed to `main` at `4cdbbe5` and independently re-verified by the [2026-07-07-v2 audit](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#m-03-prior-report--bootstrap-path-mixing-desyncs-activeprivgroupcount--confirmed-fixed).

---

### R-07 — Emergency-Pause Capability (Now Implemented; Residual Scope/Governance Risk)

**Category**: Availability/Governance · **Severity**: Medium · **5-Yr Probability**: 3% (was 15%) · **Residual Risk**: Low (was Medium) · **Status**: Mitigated (2026-07-07)
**Related Finding**: [M-01](./2026-07-07-audit-report-ai-claude-sonnet-5.md#m-01-paused-has-no-admin-change-path-to-ever-be-set-and-existing-checks-are-inconsistent)

**Why 15% originally**: this scored the probability that, over 5 years across the population of deployed Algo Safe instances, at least one operator experiences a scenario (suspected key compromise, urgent need to halt activity while re-establishing governance) where the *absence* of a working pause capability results in measurably worse outcomes than if one had existed. Given that key-compromise events (R-02) are themselves fairly probable at 35%, and a working pause would materially help in a meaningful fraction of those, 15% reflected that overlap while accounting for the fact that most compromise scenarios are also addressable via a governed admin change (slower, but functional) even without a dedicated pause.

**Why 3% now**: `ADM_SET_PAUSED` is implemented and correctly scoped — it gates fund-moving transaction-group proposal/append/execute paths only, while governance (including unpausing) is deliberately never blocked by pause, closing the self-lockout risk a naive implementation would have introduced. Residual 3% reflects genuinely operational risk that remains regardless of code correctness: an admin-privileged group must still notice a compromise and coordinate a threshold-gated pause proposal in time to matter (pause is not instant/unilateral — it still requires the same M-of-N governance as any other admin change), and operators may simply not configure or rehearse the pause procedure before they need it.

**Mitigation path**: fixed in `contract.algo.ts` v1.7.0, committed to `main` at `4cdbbe5` and independently re-verified by the [2026-07-07-v2 audit](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#m-01-prior-report--paused-unreachable--inconsistent--confirmed-fixed). Residual risk is operational (documentation/runbook, incident-response rehearsal), not further code.

---

### R-08 — Aggregate Multi-Chunk Transaction Count Exceeds AVM Limit

**Category**: Availability · **Severity**: Medium · **5-Yr Probability**: <1% (was 10%) · **Residual Risk**: Low (was Medium) · **Status**: Mitigated (2026-07-07)
**Related Finding**: [M-02](./2026-07-07-audit-report-ai-claude-sonnet-5.md#m-02-no-aggregate-transaction-count-bound-across-multi-chunk-payloads)

**Why 10% originally**: requires a proposer to construct a proposal near/at the boundary of the six-chunk design, which is more likely to occur organically (an operator legitimately trying to batch a large set of transactions and not realizing the aggregate cap) than adversarially. No fund-loss path; pure availability/griefing impact bounded the severity to Medium.

**Why <1% now**: `appendTransactionGroupPayload` tracks a running `totalTxns` (correctly handling slot overwrites without double-counting) and rejects any append that would push the aggregate past `MAX_GROUP_TXNS`, failing fast with a clear error at append time instead of a generic AVM panic at execution time. Regression-tested, including the boundary (exactly 16 succeeds) and overwrite-correctness cases.

**Mitigation path**: fixed in `contract.algo.ts` v1.7.0, committed to `main` at `4cdbbe5` and independently re-verified against its boundary regression test by the [2026-07-07-v2 audit](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#m-02-prior-report--no-aggregate-transaction-count-bound--confirmed-fixed).

---

### R-09 — Spending-Limit Bypass via Close-Out Sweep Miscounting

**Category**: Economic · **Severity**: High · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated (v3.5.0, see R-55)

A `hasClose`/`hasAssetClose` payment/transfer sweeping the full account balance while only the declared `amount` counts against the daily/monthly limit.

**Why <1%**: independently re-verified in this audit — `_executeTransactionGroup` (contract.algo.ts:915-934) correctly reads live `op.balance`/`op.AssetHolding.assetBalance` for close-outs rather than the declared amount. Residual probability reflects only the general possibility of an undiscovered edge case in this logic, not a known gap.

**2026-12-23 update — re-opened**: the original fix still counts the live balance, but reads it before any inner transaction runs. An app-call inflow earlier in the same proposal is therefore swept without being counted. This also corrects the 2026-07-06 v3 audit's [I-05], which concluded the tally never under-counts. The score mirrors R-55, which carries the reasoning; close both together.

**2026-12-24 update**: closed together with R-55. Safes older than v3.5.0 remain exposed until they are migrated.

---

### R-10 — Spending-Limit Bypass via Multi-Proposal/Period-Boundary Timing

**Category**: Economic · **Severity**: Medium · **5-Yr Probability**: 5% · **Residual Risk**: Medium · **Status**: Partially Mitigated

Splitting transfers across multiple proposals timed around a daily/monthly period rollover to exceed the "intended" period limit (e.g. one transfer just before midnight-equivalent rollover, another just after).

**Why 5%**: this is a real, structurally-inherent property of any fixed-window (rather than sliding-window) rate limiter, not a contract bug — the contract's daily/monthly limits are deliberately simple fixed-window counters, and two transfers straddling a rollover boundary can legitimately each use the full per-period allowance within a short elapsed time. This is a known, generally-accepted tradeoff for fixed-window limiters (vs. the complexity of a sliding window) and is unlikely to be considered a "bypass" by most operators, but should be understood as a limitation, not a guarantee of strict period-boundary enforcement.

**Mitigation path**: document the fixed-window (not sliding-window) nature of the limit explicitly; consider a sliding-window design only if a specific deployment's threat model requires it.

---

### R-11 — Double-Execution / Replay

**Category**: State Machine · **Severity**: Critical · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated

`STATUS_EXECUTED` verified as a one-way terminal state reachable only from `STATUS_READY`, checked before any mutation in `_executeProposalInternal`. No path found to re-enter execution on an already-executed or cancelled proposal.

---

### R-12 — Box-Key Collision

**Category**: State Machine · **Severity**: Critical · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated

`TXG_KEY_MULT=7` (> the max payload index of 6) verified collision-free by construction for `transactionGroups`; composite keys for `members`/`approvals` use fixed-width `{id, Account}` tuples with no variable-length components that could cause ambiguous concatenation.

---

### R-13 — Cooldown-Arithmetic Overflow

**Category**: State Machine · **Severity**: High · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated

`lastExecutionRound + cooldownRounds` permanently panicking a group's execution path. `MAX_COOLDOWN_ROUNDS` (10,000,000) bounds `cooldownRounds` far below any value that could combine with a realistic round number to overflow `uint64`, verified at both `ADM_CREATE_GROUP`/`ADM_SET_POLICY` and `bootstrapGroup`.

---

### R-14 — Reentrancy

**Category**: Access Control · **Severity**: Critical · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: N/A (protocol-enforced)

The AVM ledger evaluator disallows an application calling itself, directly or indirectly, independent of any contract-level code. This is a platform guarantee, not an Algo Safe-specific mitigation — probability reflects only the (very low) risk of a future Algorand protocol change relaxing this guarantee without the ecosystem noticing.

---

### R-15 — Self-AppId Call Without Contract-Level Guard

**Category**: Access Control · **Severity**: Low · **5-Yr Probability**: <1% (was 3%) · **Residual Risk**: Low · **Status**: Mitigated (2026-07-07)
**Related Finding**: [L-01](./2026-07-07-audit-report-ai-claude-sonnet-5.md#l-01-no-defensive-check-against-a-transaction-group-proposal-targeting-the-safes-own-appid)

Purely a diagnosability gap given R-14's protocol-level backstop; probability reflected the chance this ever produced a confusing support incident (proposer confused by a generic AVM panic) rather than any security impact.

**Remediation**: `_validateApp` now asserts `tx.appId !== Global.currentApplicationId.id` explicitly, giving a clear contract-level error (`'self-call not allowed'`) instead of relying solely on the AVM's protocol-level backstop. Regression-tested.

**Mitigation path**: fixed in `contract.algo.ts` v1.7.0, committed to `main` at `4cdbbe5` and independently re-verified by the [2026-07-07-v2 audit](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#l-01-prior-report--no-defensive-self-appid-check--confirmed-fixed).

---

### R-16 — Malformed/Adversarial ARC4 Payload Decoding

**Category**: Access Control · **Severity**: Medium · **5-Yr Probability**: 4% · **Residual Risk**: Low · **Status**: Monitoring

Stored `SafeTxn.data` bytes that don't match their declared `txType` discriminator's expected ARC4 shape.

**Why 4%**: `decodeArc4<T>` is a strongly-typed ARC4 decode operation; malformed bytes not matching the target struct's shape are expected to fail the decode (revert) rather than silently misinterpret adjacent fields, consistent with ARC4's self-describing tuple encoding. Not independently fuzz-tested in this audit (see recommendation in §10 of the audit report), hence "Monitoring" rather than "Mitigated."

---

### R-17 — Rekey Misuse

**Category**: Governance · **Severity**: Critical · **5-Yr Probability**: 6% · **Residual Risk**: High · **Status**: Partially Mitigated

`ACT_REKEY` combined with `PRIV_GROUP` lets a governed group hand full control of the safe (or a rekeyed external sender) to an arbitrary address. Validated as correctly gated (both bits required, checked at execution time against live state) — this is a correctness pass, not a design flaw.

**Why 6%**: this is an inherently high-consequence action by design (irreversible transfer of control), so even with correct access-control gating, probability reflects the chance that a governed group with legitimate `ACT_REKEY`+`PRIV_GROUP` privileges is itself compromised/colludes (a subset of R-02/R-03), or that a rekey proposal's destination address is mistyped/misconfigured with no on-chain way to detect the error before execution (a fat-fingered address is indistinguishable on-chain from an intended one).

**Mitigation path**: UI/UX safeguards (address confirmation, allowlisting known-good rekey destinations, perhaps requiring a higher/dedicated threshold specifically for rekey proposals) — largely outside the contract's own trust boundary, though the contract already correctly requires the strictest privilege combination (`ACT_REKEY` + `PRIV_GROUP`) for this action class.

---

### R-18 — `ACT_APPL` Broad Trust Grant

**Category**: Governance · **Severity**: High · **5-Yr Probability**: 10% · **Residual Risk**: Medium · **Status**: Monitoring
**Related Finding**: [I-02](./2026-07-07-audit-report-ai-claude-sonnet-5.md#i-02-act_appl-is-a-broad-trust-grant)

A group with `ACT_APPL` can trigger a call into any application ID with the safe's authority for that call, subject only to resource-reference limits, not an allowlist.

**Why 10%**: reflects the probability that an operator grants `ACT_APPL` to a group without appreciating its breadth (treating it as "just app calls" rather than "arbitrary contract interaction"), later approving a proposal that calls into a malicious or buggy external contract. This is a governance/documentation risk, not a contract defect — the contract's job (correctly done) is to gate the *bit*, not to vet every possible callee.

**Mitigation path**: documentation/UX callout per the audit recommendation.

**2026-12-23 update**: raised because `ACT_APPL` combined with a transfer right currently defeats the group's spending limit (R-55). Return to 10% / Medium once R-55 is fixed.

**2026-12-24 update**: back to its earlier score, as R-55 is fixed in v3.5.0.

---

### R-19 — Migration to a Compromised or Buggy Successor Contract

**Category**: Upgrade/Migration · **Severity**: Critical · **5-Yr Probability**: 5% · **Residual Risk**: High · **Status**: Partially Mitigated

`deployClonedSafe`/`buildMigrationRekeyPayload` (`src/migration.ts`) rekey a safe's controlled addresses to a newly deployed contract instance. If that new instance is deployed from a compromised build pipeline, a tampered npm package, or simply a contract version with an undiscovered critical bug, migration transfers full custody to it.

**Why 5%**: bounded by the fact that migration is itself a governed, threshold-gated action (requires the same M-of-N consensus as any other admin/rekey change) — an attacker would need to either compromise the build/release pipeline (a supply-chain event, see R-27/R-28) or socially engineer a legitimate governance quorum into approving migration to an illegitimate target.

**Mitigation path**: verify bytecode hashes (per this audit's own methodology) before any governance vote to migrate; consider requiring a higher threshold specifically for migration/rekey-class proposals; reproducible-build verification for the `algo-safe` npm package.

---

### R-20 — Incomplete Migration Leaves Dual-Custody Exposure

**Category**: Upgrade/Migration · **Severity**: Medium · **5-Yr Probability**: 8% · **Residual Risk**: Medium · **Status**: Partially Mitigated

Between `finalizeBootstrap` on the new safe and the old safe's rekey proposal actually executing, the old safe remains the sole custodian of all registered addresses (confirmed correct in this audit — the new safe controls nothing until the rekey lands). The risk is procedural: an operator believing migration is "done" after deploying/seeding the new safe, while the old safe (and its original signer set/threshold) remains the actual point of control until the rekey proposal executes.

**Why 8%**: a plausible operational sequencing mistake (declaring migration complete prematurely) rather than a code defect; the underlying mechanics are sound and atomic once the rekey proposal does execute.

**Mitigation path**: `fetchSafeVersionStatus`/UI should clearly distinguish "new safe deployed and seeded" from "migration complete" (rekey executed) states.

**2026-12-23 update**: addresses missing from the registry are left behind by a migration, and the old safe cannot use them after it rekeys itself. The registry form that should prevent this is broken (R-57). The specific repeated-upgrade case is scored separately as R-56.

**2026-12-24 update**: the upgrade page now reads the migration state from the chain, moves long address lists in several proposals with the safe itself last, and warns about unregistered addresses if the network has an indexer. The registry form works again (R-57).

---

### R-21 — ABI/Constant Drift Between Contract and Off-Chain Library

**Category**: Integration/Client · **Severity**: High · **5-Yr Probability**: 4% · **Residual Risk**: Medium · **Status**: Mitigated (as of this audit; requires re-verification per release)

**Why 4%**: verified byte-for-byte consistent as of this audit (§3 Executive Summary; all 6 codecs, all bitmask constants). Non-zero probability reflects the risk that a *future* contract change updates a struct's field order without a corresponding, equally careful update to `safe-tx.ts`'s codec strings — a manual, error-prone step with no compiler enforcement linking the two (PuyaTs types and algosdk ABI type strings are declared independently). This is exactly the kind of drift `CLAUDE.md` already calls out as a standing risk.

**Mitigation path**: every future audit (and ideally CI) should re-verify this checklist item explicitly; consider a codegen step that derives the off-chain codec strings directly from the ARC56 spec rather than hand-maintaining them.

---

### R-22 — Frontend Misrepresents Proposal Content Before Signing

**Category**: Integration/Client · **Severity**: High · **5-Yr Probability**: 15% · **Residual Risk**: High · **Status**: Open (frontend out of this contract audit's scope)

A compromised, buggy, or malicious frontend (or wallet-connect intermediary) could decode and display a proposal's content inaccurately, causing a signer to approve something other than what they believe they're approving — conceptually related to, but distinct from, R-01 (which is a contract-level gap; this is a client-trust gap that exists for *any* correctly-behaving contract).

**Why 15%**: frontend/supply-chain compromise (malicious dependency, compromised CDN/build, DNS hijack of a hosted UI) is a well-documented, recurring attack class against Web3 UIs industry-wide, independent of Algo Safe's own code quality. `CLAUDE.md` already flags known ABI-decoder migration debt in `algoSafeProposals.ts`, which — if left unresolved — compounds this risk by potentially displaying stale/incorrect previews even without any malicious intent.

**Mitigation path**: out of this contract-focused audit's scope; recommend a dedicated frontend security review, subresource integrity for hosted assets, and encouraging signers to independently verify proposal content via a second, trusted channel (e.g. directly querying `getTransactionGroup` via a CLI) for high-value approvals.

**2026-10-15 note**: a concrete, non-malicious instance was found — an asset-config payload with all-zero role addresses is an asset *destroy* under protocol rules but renders as "Reconfigure asset" (R-52). Kept at 15%/Open; R-52 tracks the specific defect.

---

### R-23 — Client Fails to Detect Deployed Contract Version

**Category**: Integration/Client · **Severity**: Medium · **5-Yr Probability**: 5% · **Residual Risk**: Low · **Status**: Mitigated

`getAlgoSafeContractVersion` hashes the live approval program and falls back to `'latest'` only for genuinely unrecognized hashes (verified in this audit). Residual probability reflects integrators bypassing `buildAlgoSafeAppClient`/`getClient` and hand-rolling their own client construction without version detection (a misuse risk, not a library defect).

---

### R-24 — Box MBR Under-Funding Causes Inconsistent Partial State

**Category**: Availability · **Severity**: Medium · **5-Yr Probability**: 6% · **Residual Risk**: Low · **Status**: Mitigated (atomic failure)

An under-funded safe attempting an operation that needs a new box. Algorand's box-creation semantics fail the whole transaction if MBR isn't available (atomic, no partial commit), so this manifests as a clear failure rather than corrupted state — a funding/UX issue, not a security defect. Not independently exercised by a dedicated e2e test in the current suite (see §10 testing recommendation).

---

### R-25 — Approval-Program Size Exceeds Ceiling in a Future Change

**Category**: Availability · **Severity**: Medium · **5-Yr Probability**: **15%** (was 85%) · **Residual Risk**: **Low** (was High) · **Status**: **Mitigated** (2026-07-12 remediation)
**Related Finding**: [C-01](./2026-07-12-audit-report-ai-claude-sonnet-4-6.md#c-01-approval-program-size-at-81878192-bytes--5-byte-margin)

**Why 85%**: The v2.0.0 release consumed essentially all remaining program-size headroom — the approval program is now 8,187/8,192 bytes (5 bytes = 0.06% free). The prior 20% estimate was calibrated against an 8.5% margin and a trend of steady consumption. With the margin now at 0.06%, the probability of hitting the ceiling is not "20% over 5 years" — it is virtually certain the *very next change to `contract.algo.ts`* will require either finding size savings or failing deployment. Re-scored to 85% rather than 100% to allow for the possibility that the team performs a size-reduction pass before any new feature work, keeping the ceiling from being crossed.

**Why "Open — critical blocker"**: this was previously "Monitoring" as an extrapolation-of-trend risk. It is now an active, immediate constraint: no further code can be added to the contract without first finding more than 5 bytes of savings.

**Mitigation (2026-07-12, same-day remediation, v3.0.0)**: a size-reduction pass shipped as contract v3.0.0: all 12 read-only ABI getters removed (replaced by off-chain box/state readers in `src/on-chain.ts`), the two bootstrap paths consolidated into a shared `_seedGroup`, and payload validation for pay/axfer/keyreg/acfg/rekey externalised to the hash-pinned, immutable `AlgoSafeTxnValidator` library contract called via inner app call. The approval program is now **6,968/8,192 bytes (15% free)**. A CI gate (`scripts/check-program-size.ts`, wired into `pnpm build`) fails any build over **7,800 bytes**, so size creep is caught in the PR that introduces it. Residual probability reflects long-horizon feature growth, now bounded by the gate.

**2026-10-15 update**: v3.3.0 measures 7,166/8,192 bytes (1,026 bytes to the ceiling, 634 to the gate) — ~200 bytes consumed by v3.1.0–v3.3.0 hardening. The R-49 fix set (drop the cancelled-prune gate, add an expiry cap, prune approval boxes) is net-neutral to slightly negative in size. Unchanged at 15%/Mitigated.

**2026-12-23 update**: v3.4.0 measures 7,171/8,192 bytes (1,021 to the ceiling, 629 to the gate). Consensus v43 also allows more program pages for a surcharge (R-26). Unchanged at 15%/Mitigated.

---

### R-26 — Algorand Consensus Parameter Changes Invalidate Hard-Coded Limits

**Category**: Protocol/AVM · **Severity**: Medium · **5-Yr Probability**: 25% (was 15%) · **Residual Risk**: Medium · **Status**: Monitoring

`MAX_APP_ARGS`, `MAX_APP_TOTAL_ARG_LEN`, `MAX_APP_ACCOUNTS`, `MAX_APP_FOREIGN_APPS/ASSETS`, `MAX_APP_TOTAL_REFS`, and the implicit 16-transaction group-size assumption (M-02/R-08) all hard-code current Algorand consensus parameters. A future consensus upgrade raising (or, less likely, lowering) any of these would not break the contract's safety, but could make it needlessly conservative (raised limits: leaving capability on the table) or, in the lowering direction, could in principle make an already-approved-but-unexecuted proposal's assumptions stale.

**Why 15%**: Algorand has changed these exact parameters before over its history (application resource limits have been raised multiple times since inception), making at least one more such change over 5 years quite plausible; severity is Medium because the contract is non-upgradable, so adapting to a favorable change (e.g. supporting bigger app calls) would require a full migration (R-19/R-20 apply), not because of any safety break.

**Mitigation path**: periodic review of these constants against current consensus parameters, documented as a recurring audit checklist item (already present in `AI-AUDIT-INSTRUCTIONS.md`).

**2026-12-23 update**: consensus v43 is live on MainNet and TestNet. It allows 8 accounts per app call (the contract allows 4), up to 16,384 argument bytes (contract: 2,048) and 7 extra program pages (documented ceiling: 3). All drift so far is in the safe direction. Raised because some safes will probably meet a legitimate app call they cannot make.

**2026-12-24 update**: v3.7.0 allows 8 accounts per app call, as consensus v43 does. A payload with that many executes only in a group with another app call that makes some of them available. Larger app arguments and transaction access lists are still unsupported, and any further change again requires a migration, so the score stays.

---

### R-27 — PuyaTs/Compiler Miscompilation

**Category**: Supply Chain · **Severity**: Critical · **5-Yr Probability**: 2% · **Residual Risk**: Medium · **Status**: Accepted (industry-wide)

A bug in the PuyaTs compiler or the underlying `puya` toolchain producing AVM bytecode that doesn't faithfully implement the TypeScript source.

**Why 2%**: this is the same class of risk every smart-contract ecosystem accepts with respect to its compiler (Solidity, Move, Cairo, etc.); PuyaTs is actively maintained and has a growing track record, but is younger and less battle-tested than more mature toolchains, which is reflected in the probability being non-trivial rather than negligible.

**Mitigation path**: this audit's bytecode-hash verification step and TEAL-level program-size check are partial mitigations (catching unexpected size/structure changes); full mitigation would require independent TEAL-source review, which is out of scope for a source-level audit but worth considering for a dedicated high-value deployment.

---

### R-28 — `algosdk`/`algokit-utils` Dependency Vulnerability

**Category**: Supply Chain · **Severity**: Medium · **5-Yr Probability**: 10% · **Residual Risk**: Low · **Status**: Monitoring

**Why 10%**: reflects general npm-ecosystem dependency-vulnerability base rates over a 5-year window for actively-used packages; severity capped at Medium (not Critical) because these libraries are client/tooling-side, not part of the on-chain trust boundary — a vulnerability here would most plausibly affect transaction construction/signing tooling rather than the deployed contract's own guarantees.

**Mitigation path**: standard dependency-scanning/update hygiene (Dependabot or equivalent), not specific to Algo Safe.

**2026-12-23 update**: `pnpm audit` reports one high advisory (`decode-uri-component`, denial of service, through wallet connectors), five moderate and one low in the workspace root. None affects keys, signing or on-chain code, so the score is unchanged. Stale x402 lockfiles should be regenerated. See [I-02](./2026-12-23-audit-report-ai-claude-opus-5-6.md).

**2026-12-24 update**: build and test tooling advisories were resolved and the x402 lockfiles refreshed. Three remain: `decode-uri-component` (1 high, 1 moderate; the patched release is ESM-only and WalletConnect v1 cannot load it) and `elliptic` (low; the fixed version is not on npm). The `algo-safe` package on npm is outdated: its `latest` tag deploys contract v1.2.0 and `next` v3.2.0, because every publishing run since 2026-10-10 has failed. Score unchanged.

---

### R-29 — Classical Cryptanalysis of ed25519

**Category**: Cryptographic · **Severity**: Critical · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Accepted (industry-wide)

No known classical attack meaningfully threatens ed25519 within any realistic planning horizon; this is an industry-wide baseline risk common to virtually all blockchain systems, not specific to Algo Safe.

---

### R-30 — Cryptographically-Relevant Quantum Computer Breaks ed25519 Signer Keys

**Category**: Cryptographic · **Severity**: Critical · **5-Yr Probability**: <1% (within the 5-year window specifically) · **Residual Risk**: Low (near-term) · **Status**: Monitoring (architecture anticipates it)

**Why <1% over 5 years specifically**: mainstream expert consensus on cryptographically-relevant quantum computers (capable of breaking ed25519/ECC at practical scale) generally places this well beyond a 5-year horizon (estimates commonly range 10–20+ years out, with significant uncertainty). Worth registering explicitly because `Member.accountType` (`contract.algo.ts:135`) already reserves a `5 = quantum` account type, showing the design has deliberately anticipated the need for post-quantum signer support — a notable, forward-looking architectural choice worth crediting, even though the underlying quantum-signature verification path is not yet implemented in the reviewed contract.

**Mitigation path**: monitor NIST post-quantum signature standardization and Algorand ecosystem support; the `accountType` extensibility point already exists to add a quantum-resistant signer path when needed, without requiring a full redesign.

---

### R-31 — Block-Timestamp Manipulation Games Spend-Limit Rollover

**Category**: Economic · **Severity**: Low · **5-Yr Probability**: 3% · **Residual Risk**: Low · **Status**: Accepted (protocol-bounded)

Algorand block proposers have only bounded influence over `Global.latestTimestamp` (consensus-enforced monotonicity and limited drift tolerance), constraining how much a proposer could shift a period-rollover boundary in their favor. Combined with the fact that gaming this only ever grants the *proposer's own* group extra headroom within limits that group's own privileged admins already control the size of (see R-10's note on `ADM_SET_POLICY` granting arbitrary limit changes directly), this is a low-severity, low-probability, largely theoretical concern.

---

### R-32 — Regulatory/Custody Classification Risk

**Category**: Regulatory · **Severity**: Medium · **5-Yr Probability**: 20% · **Residual Risk**: Medium · **Status**: Monitoring

Operators deploying Algo Safe instances to custody third-party funds (as opposed to purely self-custody) may fall under evolving money-transmission/custody regulatory regimes in various jurisdictions, independent of the contract's technical soundness.

**Why 20%**: reflects the continued global trend of regulatory frameworks for digital-asset custody maturing and expanding over a 5-year horizon; this is a near-certainty at the ecosystem level (some jurisdiction, somewhere, will refine custody rules that touch smart-account operators) even though it is not something the contract's code can address.

**Mitigation path**: this is explicitly a legal/operational concern for parties *deploying and operating* Algo Safe instances, not a code-security recommendation; noted here for completeness of a professional risk register, not as an audit action item.

---

### R-33 — Project Documentation Lags Behind Shipped Breaking ABI Changes

**Category**: Integration/Client · **Severity**: Medium · **5-Yr Probability**: 10% (was 15%) · **Residual Risk**: Medium · **Status**: Partially Mitigated (2026-07-07)
**Related Finding**: [M-01 (2026-07-07-v2)](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#m-01-this-report-claudemd-and-product-descriptionmd-are-stale-relative-to-the-v170-breaking-change)

`CLAUDE.md`'s "Breaking changes seen across versions" section (the document's own designated source of truth for this exact class of change) and `PRODUCT-DESCRIPTION.md`'s sequence/class diagrams were not updated alongside the v1.7.0 change that added a required `expectedPayloadVersion` argument to `approveProposal` and a new `ADM_SET_PAUSED` admin-change type.

**Why 15% originally**: this is a recurring pattern risk, not a one-off — the contract has shipped multiple breaking versions before (v1.0 through v1.7.0) and each requires a disciplined, manual documentation update with no compiler/CI enforcement linking `contract.algo.ts` to the two Markdown documents. The probability reflects the base rate of *at least one* future version bump over a 5-year horizon shipping without a corresponding doc update, given this has now happened at least once (v1.7.0, this finding) despite `CLAUDE.md` explicitly calling out the requirement for itself. Severity is Medium (not High) because the failure mode is a loud ABI-encoding error for integrators, not a silent on-chain security gap — no path to fund loss identified.

**Why 10% / Partially Mitigated now**: the specific v1.7.0 gap was closed same-day (all five M-01 v2 recommendation items implemented: `CLAUDE.md` gained v1.6.0/v1.7.0/v1.8.0 breaking-change bullets; `PRODUCT-DESCRIPTION.md` corrected at every cited location — working tree, not yet committed). The probability drops only modestly because the *structural* risk is unchanged: doc sync is still a manual, unenforced step, so the recurrence risk for future version bumps persists until a mechanical check exists.

**Mitigation path**: remaining action is process-level — add a lightweight CI check (e.g. grep `CLAUDE.md` for the current `CONTRACT_VERSION` string, failing the build if it's absent) so a version bump without a matching doc update is caught mechanically rather than relying on the next audit to catch it. Entry closes to Mitigated when that exists.

**2026-07-12 update (Fable 5 audit) — RECURRED, re-scored 10% → 15%, Status → Open**: the v3.0.0 release (the largest ABI break to date: all 12 read-only getters removed, `createApplication` signature changed, validator architecture introduced) shipped with `CLAUDE.md` fully updated but `PRODUCT-DESCRIPTION.md` untouched — it still documents `getConfig`/`getSignerGroup`/`getProposal`/`getTransactionGroup` (lines 684–687) and instructs signers to read `payloadVersion` "via `getProposal`" (line 711), and contains no mention of the validator contract. This is the second realized instance of exactly this risk (v1.7.0 was the first), confirming the structural nature of the gap: without the mechanical CI check, recurrence tracks every breaking release. See [M-02](./2026-07-12-audit-report-ai-claude-fable-5.md).

**2026-07-16 update — confirmed Partially Mitigated at 12% at the committed v3.1.0**: `CLAUDE.md` carries the v3.1.0 breaking-changes bullet and `PRODUCT-DESCRIPTION.md` documents the validator architecture and the v3 read-surface. Two minor wording inaccuracies remain (epoch invalidation described as "re-approved" instead of "re-created" — [I-02 2026-07-16](./2026-07-16-audit-report-ai-claude-fable-5.md) — and no disclosure of the custodian opt-in guard gap / `FAR_EXPIRY` MBR consequence, tracked under R-41/R-42). The structural CI doc-sync check is still absent, so status and probability are unchanged.

**2026-07-16 same-day remediation**: both wording gaps closed — `CLAUDE.md`/`PRODUCT-DESCRIPTION.md` now say "re-created" (I-02); the custodian opt-in guard precondition (R-42/L-01 fix) and the `FAR_EXPIRY` test-only guidance (R-41/M-01 fix) are documented in `PRODUCT-DESCRIPTION.md` and `README.md` respectively, plus a new v3.2.0 `CLAUDE.md` breaking-changes bullet. The structural CI doc-sync check is still absent (unchanged, kept at 12%/Partially Mitigated) — this remains the one open recommendation from R-33 across every audit to date.

**2026-10-15 update — kept at 12%/Partially Mitigated**: v3.3.0 is documented (`CLAUDE.md` bullet, README cancel note). Residual drift found: `CLAUDE.md` still tells readers to use the removed `isRekeyedAddress`/`getRekeyedAddress`/`getActivePrivGroupCount` getters and says `getAlgoSafeContractVersion` returns `undefined` when the code returns `'latest'`; `PRODUCT-DESCRIPTION.md` still describes `pruneProposal` as "terminal, expired" and its state diagram predates the v3.3.0 cancel rule; `AI-AUDIT-INSTRUCTIONS.md` still lists the removed getters. See [I-03 2026-10-15](./2026-10-15-audit-report-ai-claude-fable-5-1.md).

**2026-12-23 update**: new drift found, including a claim in `CLAUDE.md` and `PRODUCT-DESCRIPTION.md` that a close-out cannot bypass a spending limit (disproved by R-55) and an incorrect statement about control after an upgrade (R-56). Score unchanged at 12% because v3.4.0's own changes are documented. The CI doc-sync check is still absent. See [I-03](./2026-12-23-audit-report-ai-claude-opus-5-6.md).

**2026-12-24 update**: the drift listed in I-03 is corrected, and v3.5.0 to v3.7.0 are documented. The CI doc-sync check is still absent, so the score stays.

---

### R-34 — Off-Chain Keyreg Mapping Misclassifies "Go Offline" as Online

**Category**: Integration/Client · **Severity**: Low · **5-Yr Probability**: <1% (was 3%) · **Residual Risk**: Low · **Status**: Mitigated (2026-07-07)
**Related Finding**: [L-02 (2026-07-07-v2)](./2026-07-07-audit-report-ai-claude-sonnet-5-v2.md#l-02-this-report-off-chain-algosdktxntosafetxn-misclassifies-a-standard-go-offline-key-registration-as-online)

`algosdkTxnToSafeTxn`'s keyreg branch derived the contract's `online` flag solely from `nonParticipation`, not from whether vote/selection/state-proof keys are present — the conventional Algorand "go offline" transaction (keys omitted, `nonParticipation` unset) was misclassified as `online: 1n` with empty keys.

**Why 3% originally**: bounded by two factors — (a) key registration is already a rare transaction type relative to payments/transfers in typical safe usage, and (b) the most likely failure mode is a loud AVM rejection at execution (wrong key size) rather than a silent safety issue, so the realistic cost is wasted proposal-coordination effort, not fund loss or an incorrect online/offline participation state actually reaching consensus. Severity is Low for the same reason.

**Why <1% now**: the mapping now derives `online` from key presence (`voteKey && !nonParticipation`), covering all three cases (standard offline, permanent opt-out, keys-supplied online), each exercised by the new round-trip regression test in `contract.e2e.spec.ts`. Residual probability reflects only the chance of an undiscovered gap in the fix.

**Mitigation path**: fixed same-day in `src/safe-tx.ts` (working tree, not yet committed). No further action pending commit/release.

---

### R-35 — Custodian Group Dissolution Orphans Member Boxes (Permanent MBR Loss)

**Category**: Availability · **Severity**: Medium · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (2026-07-12 remediation, v3.0.0)
**Related Finding**: [M-01](./2026-07-12-audit-report-ai-claude-sonnet-4-6.md#m-01-custodian-group-dissolution-orphans-member-boxes-permanent-mbr-loss)

When a custodian group is dissolved via `ADM_DISSOLVE_CUSTODIAN`, `contract.algo.ts` deletes the group box but does not delete the member boxes (`members({groupId: gid, account: addr})`). After dissolution, `_adminRemoveMember` panics because it reads the now-deleted group box. The MBR locked in each member box (~2,500–3,000 µALGO per member) is permanently irrecoverable.

**Why 15%**: Custodian groups are a new feature in v2.0.0 and not yet widely deployed. Probability reflects the likelihood that, over a 5-year horizon, operators create and then dissolve custodian groups at least once (either as part of DeFi protocol lifecycle management or error correction), triggering the MBR loss. The amount per incident is small (bounded by member count), but it is a structural defect in the dissolution path that will affect any operator who uses the feature without workarounds.

**Why Medium (not Low)**: While the per-incident MBR loss is bounded (~5,000–15,000 µALGO for typical 2–5 member custodian groups), it is a permanent, irrecoverable loss with no workaround once dissolution executes. "Permanent and irrecoverable" bumps this above a pure Low severity.

**Mitigation (2026-07-12, v3.0.0)**: `ADM_DISSOLVE_CUSTODIAN` now requires `memberCount === 1` and the dissolve change's `memberAddr` to name that last member; the member box is deleted together with the group box. Extra members are removed beforehand via `ADM_REMOVE_MEMBER` (which already reclaims their boxes), so no box is orphaned by dissolution. Regression-tested in `contract.e2e.spec.ts` (M-01 tests).

---

### R-36 — Proposal Boxes for Dissolved Custodian Groups Cannot Be Pruned (Permanent MBR Loss)

**Category**: Availability · **Severity**: Medium · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (2026-07-12 remediation, v3.0.0)
**Related Finding**: [M-02](./2026-07-12-audit-report-ai-claude-sonnet-4-6.md#m-02-proposal-boxes-for-dissolved-custodian-groups-cannot-be-pruned-permanent-mbr-loss)

`pruneProposal` calls `_assertMember(proposal.groupId)`, which first asserts `this.groups(groupId).exists`. After `ADM_DISSOLVE_CUSTODIAN` deletes the group box, this assertion fails for all proposals linked to the dissolved group — including already-cancelled and already-executed proposals past their expiry round. Proposal boxes, payload chunk boxes, and approval boxes for those proposals are permanently irrecoverable.

**Why 15%**: Same base rate as R-35 (same dissolution event triggers both). The MBR loss from proposal boxes is larger than from member boxes: a multi-chunk proposal with 3 payload slots and 3 approvals could lock 20,000–30,000 µALGO permanently. Like R-35, the risk is structural and will affect any custodian group that has had proposals created during its lifetime before dissolution.

**Mitigation (2026-07-12, v3.0.0)**: `pruneProposal` now applies the membership check only while the group box still exists; once the group is dissolved, anyone may prune the terminal, past-expiry proposal (pruning only reclaims MBR to the app account). Regression-tested in `contract.e2e.spec.ts` (M-02 test).

---

### R-37 — `ADM_CHANGE_THRESHOLD` and `_createGroup` Allow Threshold = 0

**Category**: Governance · **Severity**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (2026-07-12 remediation, v3.0.0)
**Related Finding**: [L-01](./2026-07-12-audit-report-ai-claude-sonnet-4-6.md#l-01-adm_change_threshold-and-_creategroup-allow-threshold--0)

`_applyAdminChange` for `ADM_CHANGE_THRESHOLD` and `_createGroup` both allow `change.threshold = 0` (no lower-bound check). Setting threshold=0 is functionally equivalent to threshold=1 in the current implementation (the proposer's auto-approval satisfies `1 >= 0`), but it is semantically incorrect and creates potential confusion for frontends/tooling that display "requires X approvals." `bootstrapGroup` correctly enforces `threshold >= 1`; the inconsistency is in the governed-change paths.

**Why 5%**: requires a legitimate admin to either accidentally type 0 (fat-finger) or deliberately set a zero threshold. Functional impact is equivalent to threshold=1 in current code, so the probability reflects an operator being confused by tooling displaying "0 approvals required" rather than any security bypass. No fund-loss path identified.

**Mitigation (2026-07-12, v3.0.0)**: `ADM_CHANGE_THRESHOLD` now asserts `threshold >= 1`; `_createGroup` asserts `threshold === 1` (a new group has exactly one member). `_adminAddMember` also gained the zero-address guard from the same audit's L-02. Regression-tested in `contract.e2e.spec.ts` (L-01/L-02 tests).

---

### R-38 — Custodian Guard Containment Excludes `ACT_APPL`/`ACT_ACFG` Value Movement

**Category**: Governance/Economic · **Severity if realized**: High · **5-Yr Probability**: <1% (was 8%) · **Residual Risk**: Low (was Medium) · **Status**: **Mitigated** (v3.1.0; re-verified at the committed code by the 2026-07-16 audit)
**Related Finding**: [M-01 (Fable 5)](./2026-07-12-audit-report-ai-claude-fable-5.md)

Asset guards deduct only for `TX_PAYMENT`/`TX_ASSET` entries. A custodian group granted `ACT_APPL` can make arbitrary application calls with the safe's authority (e.g. withdrawing the safe's external-protocol deposits to an attacker address), and one granted `ACT_ACFG` can reconfigure assets the safe manages (e.g. clawback role) — value movement no guard bounds. This directly undercuts the documented custodian property ("cannot exceed their per-asset guard allocation even if the underlying protocol is compromised"), which is the feature's whole point, since the threat model explicitly assumes the custodian signer may be compromised.

**Why 8%**: requires (a) an operator granting a custodian action bits beyond pay/axfer — plausible via tooling defaults or misunderstanding of guard scope, given the documentation currently overstates the guarantee — and (b) the custodian protocol actually being compromised (a subset of general smart-contract-risk base rates for DeFi integrations over 5 years). Neither alone realizes the risk; jointly, 8% reflects custodian adoption being new but the misconfiguration being easy and invisible until exploited.

**Mitigation path**: restrict custodian `allowedActions` to `ACT_PAY|ACT_AXFER` at `_createGroup` (custodian branch) and in `ADM_SET_POLICY` when the target is a custodian (~tens of bytes against the current 1,224-byte margin); alternatively, correct the documentation to scope the guard guarantee to transfers only. Code fix preferred.

**Mitigation (2026-07-13, v3.1.0)**: shipped the code fix. A shared `_assertCustodianActions` asserts `allowedActions <= (ACT_PAY | ACT_AXFER)` for custodian groups at all three write paths — `_seedGroup`, `_createGroup` (`ADM_CREATE_CUSTODIAN`), and `ADM_SET_POLICY` on a custodian target. A custodian can no longer hold `ACT_APPL`/`ACT_ACFG`/`ACT_KEYREG`/`ACT_REKEY`, so the guard guarantee is airtight. Regression-tested (`contract.e2e.spec.ts`, "custodian groups cannot be created with, or widened to, actions beyond pay/axfer"). `PRODUCT-DESCRIPTION.md`/`CLAUDE.md` guard-scope note added. Re-scored 8% → <1%, Status → Mitigated.

---

### R-39 — Validator Library Pinning/Deployment Surface

**Category**: Upgrade/Migration · **Severity if realized**: Medium · **5-Yr Probability**: 2% · **Residual Risk**: Low · **Status**: Partially Mitigated

v3.0.0 makes every safe's payload validation depend on an external, per-network `AlgoSafeTxnValidator` deployment chosen at `createApplication` time. The on-chain design is robust: the safe verifies the target app's approval-program sha256 against a compile-time pin, and the pinned bytecode rejects update/delete forever, so a wrong or malicious validator **cannot** be pinned (verified this audit: on-chain assert + off-chain `verifyValidatorApp` + build-time `sync-validator-hash.ts` all agree on `0dd69234…`). Residual risk is operational: `VALIDATOR_DEPLOYMENTS` is still unpopulated for TestNet/MainNet (both entries `0n`), so early non-local deployments must pass hand-verified explicit app IDs; and a compromised build pipeline could alter the pinned hash itself, which folds into R-27 (compiler/supply chain). There is currently no e2e test of the pin-rejection path (see audit I-04).

**Why 2%**: the exploitable path requires subverting the build/release pipeline (R-27 territory) or an integrator bypassing both verification layers; the plain "operator pins the wrong app" mistake fails loudly on-chain.

**Mitigation path**: populate `VALIDATOR_DEPLOYMENTS` after first TestNet/MainNet deployments; add the `createApplication` pin-rejection e2e test; reproducible-build verification per R-19/R-27.

**Update (2026-07-13, v3.1.0)**: the pin-rejection e2e test now exists (`contract.e2e.spec.ts`, "createApplication rejects an app that is not the pinned validator") — it deploys a bare NoOp app and confirms safe creation reverts with `'validator bytecode mismatch'`, plus a nonexistent-app case. `VALIDATOR_DEPLOYMENTS` remains unpopulated (still requires an explicit, hand-verified app ID for non-local deployments), so status stays Partially Mitigated.

**Update (2026-07-16)**: v3.1.0 (including the pin-rejection test) is now committed to `main` and re-verified against the committed code. `VALIDATOR_DEPLOYMENTS` still holds `0n` placeholders — status unchanged.

---

### R-40 — Residual Zero-Address Input Gaps in Governed Admin Paths

**Category**: State Machine · **Severity if realized**: Low · **5-Yr Probability**: <1% (was 3%) · **Residual Risk**: Low · **Status**: **Mitigated** (v3.1.0; re-verified at the committed code by the 2026-07-16 audit)
**Related Finding**: [L-01/L-02 (Fable 5)](./2026-07-12-audit-report-ai-claude-fable-5.md)

The 2026-07-12 L-02 remediation added a zero-address guard to `_adminAddMember`, but two sibling paths still accept `Global.zeroAddress`: `_createGroup` (initial member of `ADM_CREATE_GROUP`/`ADM_CREATE_CUSTODIAN` — creates an inert group whose sole member can never sign; recoverable) and `ADM_ADD_REKEYED_ADDR` (a zero registry entry that, when consumed by `buildMigrationRekeyPayload`, becomes a premature self-rekey entry in the migration group, causing a confusing atomic-revert migration failure). Neither has a fund-loss path.

**Why 3%**: `AdminChange` has 15 mostly-unused fields per change type, making a defaulted/zeroed `memberAddr` an easy tooling mistake; impact is bounded to wasted MBR, operator confusion, and a recoverable migration failure.

**Mitigation path**: mirror the existing `'member required'`/`'address required'` asserts in both paths; defensively reject zero addresses in `buildMigrationRekeyPayload`; extend the L-02 regression tests.

**Mitigation (2026-07-13, v3.1.0)**: `_createGroup` now asserts `memberAddr !== zeroAddress`; `ADM_ADD_REKEYED_ADDR` asserts the same (mirroring `bootstrapRekeyedAddress`); `buildMigrationRekeyPayload` throws on a zero-address entry. Regression-tested (`contract.e2e.spec.ts`, "creating a group with the zero address as initial member is rejected", "registering the zero address as a rekeyed address is rejected"). Re-scored 3% → <1%, Status → Mitigated.

---

### R-41 — Terminal Proposals With Far-Future Expiry Can Never Be Pruned (Permanent MBR Loss)

**Category**: Availability · **Severity if realized**: Medium · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (re-opened 2026-10-15, closed by v3.4.0)
**Related Finding**: [M-01 (2026-07-16)](./2026-07-16-audit-report-ai-claude-fable-5.md); [H-01 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md)

`pruneProposal` required `Global.round > proposal.expiryRound` even for `STATUS_EXECUTED`/`STATUS_CANCELLED` proposals (`contract.algo.ts:757`) — a requirement that added no safety for terminal, immutable states. The exported `FAR_EXPIRY` constant (4,000,000,000 rounds, ~3 centuries ahead of MainNet) is used in every README proposal example, so the *documented default* integration pattern permanently forfeited the MBR (~10,000–40,000 µALGO per proposal) of every terminal proposal.

**Mitigation (2026-07-16, v3.2.0)**: `pruneProposal` no longer requires past-expiry for `STATUS_EXECUTED` proposals — they are prunable immediately after execution, regardless of `expiryRound`. `STATUS_CANCELLED` still requires past-expiry (a deliberate review-retention window for a cancelled-but-contested proposal), so a `FAR_EXPIRY` proposal that is cancelled rather than executed still forfeits MBR until the round catches up — README/`constants.ts` now document `FAR_EXPIRY` as test/convenience-only for that reason. Regression-tested (`contract.e2e.spec.ts`: "prunes box storage for an EXECUTED proposal immediately, regardless of expiry (v3.2.0, M-01)", "keeps the past-expiry gate for a CANCELLED proposal (v3.2.0, M-01)"). Re-scored 20% → <1%, Status → Mitigated.

**2026-10-15 update — re-opened as Partially Mitigated, 2%**: the retained `STATUS_CANCELLED` past-expiry gate is exactly the mechanism that makes R-49 *permanent*: a proposal created with `expiryRound = 2^64-1` by a hostile member can (after eviction) be cancelled but never pruned. The honest-usage probability stays low (every frontend flow uses current round + 2,000; `FAR_EXPIRY` is documented as test-only), hence 2% rather than higher; the adversarial path is scored under R-49. Closes to Mitigated when the cancelled-proposal gate is removed and/or `expiryRound` is bounded at creation.

**2026-12-23 update**: re-verified at committed code (`79db55d`); regression tests pass. Unchanged.

---

### R-42 — Custodian 0-Amount Transfers Bypass Guard Gating (Ungoverned ASA Opt-Ins)

**Category**: Governance/Economic · **Severity if realized**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated
**Related Finding**: [L-01 (2026-07-16)](./2026-07-16-audit-report-ai-claude-fable-5.md)

`_deductFromGuard` early-returned on `amount === 0` before asserting guard existence (`contract.algo.ts:1024`), so a custodian group with `ACT_AXFER` could execute 0-amount asset transfers — including ASA opt-ins — for assets with **no** configured guard.

**Mitigation (2026-07-16, v3.2.0)**: the guard-existence assert now runs before the zero-amount early return — a guard (even `lockedAmount: 0`) must exist for `(custodianGroupId, assetId)` before a custodian may touch that asset at all, including a 0-amount opt-in. Regression-tested (`contract.e2e.spec.ts`, "custodian 0-amount ASA opt-in is rejected without a guard, succeeds once a 0-locked guard exists (v3.2.0, L-01)"). `PRODUCT-DESCRIPTION.md`'s Asset Guards section documents the new precondition. Re-scored 2% → <1%, Status → Mitigated.

---

### R-43 — Box-Enumeration Cap (10,000) vs. Unbounded Approval-Box Growth

**Category**: Integration/Client · **Severity if realized**: Medium · **5-Yr Probability**: 3% · **Residual Risk**: Low · **Status**: Partially Mitigated
**Related Finding**: [L-02 (2026-07-16)](./2026-07-16-audit-report-ai-claude-fable-5.md)

`listBoxNames` / `listAssetGuards` / `listMemberAddressesForGroup` call algod's boxes endpoint with `max(10_000)` and no pagination (`src/migration.ts:25`, `src/on-chain.ts:66`). Approval boxes are never deleted by any contract path, so a busy safe's box count grows monotonically (~1 box per approval forever); past the cap, `fetchSafeCloneConfig` (migration), registry listing, and frontend member enumeration fail — for exactly the oldest, highest-value safes.

**Mitigation (2026-07-16, client library)**: the box-enumeration helpers now throw a clear, actionable error (naming the indexer as the pagination-capable alternative) whenever algod's non-paginated response exactly fills the request cap, instead of risking a silent truncated read. `fetchSafeCloneConfig` additionally cross-checks each group's enumerated member-box count against its on-chain `memberCount` and aborts loudly on any mismatch — converting the one previously-silent failure mode (a node build that truncates rather than errors) into a hard failure. Indexer-backed pagination itself (the root fix for the underlying growth) remains a follow-up, so this stays Partially Mitigated; re-scored 5% → 3% to reflect the closed silent-corruption path.

**2026-10-15 note**: the never-deleted approval boxes also contribute ~34,900 µALGO of permanent MBR per approval. The R-49 remediation proposes letting `pruneProposal` delete caller-named approval boxes, which would address both the growth and the leak at the root. Unchanged at 3%.

---

### R-44 — Single-Member Proposal Cancellation (Minority Veto)

**Category**: Governance/Availability · **Severity if realized**: Medium · **5-Yr Probability**: <1% (was 8%) · **Residual Risk**: Low (was Medium) · **Status**: **Mitigated** (v3.3.0, re-verified at the committed code 2026-10-15)
**Related Finding**: [M-01 (2026-10-14)](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)

`cancelProposal` (`contract.algo.ts:731-744`) lets the proposer **or any current group member** move an `ACTIVE`/`READY` proposal to `CANCELLED`, with no threshold and no requirement that the caller approved it. A single malicious, coerced or compromised signer in an M-of-N group can therefore cancel every proposal the others complete, including the `ADM_REMOVE_MEMBER` proposal that would evict them if they sit in the only `PRIV_GROUP` group. Confirmed with a LocalNet PoC. No funds are at risk; the impact is denial of governance and a weakened incident-response story.

**Why 8%**: it needs a hostile or compromised member inside a multi-member group (R-02 puts single-key compromise at 35% over 5 years, R-03 a malicious insider at 10%), and an attacker who cannot also steal funds has to prefer censorship or holding the safe hostage. Many attackers would not bother, so the conditional probability is modest. It would rise if the safe's only admin group has a threshold ≥ 2 with a signer who has a conflict of interest. The atomic propose + approve + execute group and a second admin group are real workarounds, but both need advance preparation.

**Mitigation path**: restrict cancellation to the proposer, an approver of that proposal, or any member once the proposal is stale (expired or epoch-invalidated), per M-01. If the behaviour is intentional, document it and ship an incident runbook. Re-score to <1% once fixed and regression-tested.

**Mitigation (2026-10-14, v3.3.0; re-verified 2026-10-15 at commit `a651740`)**: `cancelProposal` (`contract.algo.ts:740-757`) now allows the proposer, or any current member once the proposal is stale (`Global.round > expiryRound` or `membershipEpoch` ≠ `epochAtCreation`). The approver-withdraw option was deliberately rejected (any member can approve first). Regression test "cancelProposal: non-proposer cannot veto (even after approving); proposer / stale-proposal member can (v3.3.0, M-01)" passes; the frontend hides Cancel from non-proposers. Re-scored 8% → <1%. **Trade-off realised**: removing any-member cancellation also removed the only timely containment of storage griefing by a member, which is now R-49 — the two risks should be fixed together rather than by reverting this one.

---

### R-45 — Admin-Change Input Validation Gaps

**Category**: State Machine · **Severity if realized**: Low · **5-Yr Probability**: <1% (was 2%) · **Residual Risk**: Low · **Status**: **Mitigated** (v3.3.0, re-verified 2026-10-15)
**Related Finding**: [L-01, I-01 (2026-10-14)](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)

The v3.1.0 bound checks (`allowedActions <= ACT_ALL`, `adminPrivileges <= PRIV_ALL`) exist on group *creation* only. `ADM_SET_POLICY` and `ADM_SET_PRIVILEGES` store arbitrary bitmasks, and `_applyAdminChange`'s `else` branch treats every unrecognised `changeType` (0, ≥15) as `ADM_SET_PAUSED`. Both confirmed by PoC. Neither is exploitable by anyone who lacks `PRIV_GROUP`/`PRIV_POLICY`.

**Why 2%**: every precondition is an authorised admin action, so no new attacker capability. The realistic failure modes are a fuzzed or mistyped admin change that unexpectedly pauses the safe (recoverable by another admin proposal) and, much later, a reserved bit stored today becoming a live grant if a future version defines it. The latter would require a deliberate future ABI addition on a non-upgradable contract.

**Mitigation path**: ~20 bytes per branch for the bound asserts, plus `assert(changeType === 10)` in the pause branch.

**Mitigation (v3.3.0; re-verified 2026-10-15)**: `ADM_SET_POLICY` asserts `allowedActions <= ACT_ALL` (`:1335`), `ADM_SET_PRIVILEGES` asserts `adminPrivileges <= PRIV_ALL` (`:1357`), `proposeAdminChange` asserts `1 <= changeType <= 14` (`:673`) and the pause branch asserts `changeType === ADM_SET_PAUSED` (`:1439`). Two regression tests pass. Re-scored 2% → <1%. A sibling input gap, the unvalidated `groupType` in `bootstrapGroup`, is tracked separately as R-51.

---

### R-46 — Silent Field Loss in `algosdkTxnsToSafeTxnGroup`

**Category**: Integration/Client · **Severity if realized**: Low · **5-Yr Probability**: <1% (was 3%) · **Residual Risk**: Low · **Status**: **Mitigated** (v3.3.0, re-verified 2026-10-15)
**Related Finding**: [L-02 (2026-10-14)](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)

An asset-transfer's `assetSender` (clawback target) has no `SafeTxn` representation and is ignored without an error, so a clawback request (which the WalletConnect inbound flow can deliver from any dApp) becomes a transfer from the safe's own holdings. This is the same class as the 2026-07-16 I-01 keyreg fix, which was applied to one field only.

**Why 3%**: it needs a safe that is itself an asset's clawback address, a dApp that sends a clawback through the safe's WalletConnect flow, and signers who approve the converted form without noticing. Clawback addresses held by a safe are rare, so the exposure is low, but the failure is silent when it occurs.

**Mitigation path**: throw on `assetSender`; audit the remaining ignored fields (non-UTF-8 `note`, `lease`, `boxes`) for the same silent-conversion property.

**Mitigation (v3.3.0; re-verified 2026-10-15)**: `algosdkTxnToSafeTxn` throws `Unsupported transaction type: asset clawback (assetSender) …` (`safe-tx.ts:370-372`), unit-tested in `safe-tx.spec.ts`. The remaining ignored fields (`lease`, `boxes`, non-UTF-8 `note`) are loud at execution or benign and were not changed. Re-scored 3% → <1%.

---

### R-47 — ARC-56 "Verified" Display Trust Anchor

**Category**: Integration/Client · **Severity if realized**: Medium · **5-Yr Probability**: 6% · **Residual Risk**: Medium · **Status**: **Partially Mitigated** (v3.3.0; image digest pin pending)
**Related Finding**: [L-04 (2026-10-14)](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)

The new `arc56.ts` computes the real approval-program hash on chain, which is sound, but then trusts a registry (`scholtz2/arc56-registry:latest`, `imagePullPolicy: Always`) to map it to a spec. It accepts a method on a 4-byte selector match. A compromised registry image, or a collision-crafted spec, can mislabel a real call under a green banner. This sharpens R-22 rather than replacing it: the feature raises signer trust in the display, so a lie in it now costs more.

**Why 6%**: it needs compromise of an operator-controlled image or pipeline (supply-chain base rates, R-27/R-28) plus a signer set that relies on the label. A mutable tag removes the review step that would otherwise catch a bad push. The bounded blast radius (display only; threshold approvals are still required) keeps it well below R-22's 15%.

**Mitigation path**: pin the image by digest; require an embedded `byteCode.approval` hash to match the on-chain hash before returning `verified`; soften the banner wording; keep the existing fail-closed states.

**2026-10-15 update — Partially Mitigated, kept at 6%**: `verifyAppCall` now discards a spec whose embedded `byteCode.approval` does not hash to the on-chain program (`arc56.ts` `specBytecodeMatches`; template-variable specs exempt). This only catches stale or mismatched specs — a malicious registry can omit `byteCode` entirely — and the image is still `:latest` with `imagePullPolicy: Always`, so the trust anchor is unchanged. Closes further when the image is pinned by digest and the banner wording is softened.

---

### R-48 — ARC-4 Argument-Packing Decode Error

**Category**: Integration/Client · **Severity if realized**: Low · **5-Yr Probability**: <1% (was 2%) · **Residual Risk**: Low · **Status**: **Mitigated** (v3.3.0, re-verified 2026-10-15)
**Related Finding**: [L-03 (2026-10-14)](./2026-10-14-audit-report-ai-claude-sonnet-5-5.md)

`decodeAppCallArgs` treats argument 15 as direct (`MAX_DIRECT_APP_ARGS = 15`) although ARC-4 packs arguments 15 onward into one tuple when a method has more than 15 value arguments. The wrong value is shown inside a "verified" state.

**Why 2%**: methods with more than 15 arguments are rare, and the signed bytes are unaffected; only the on-screen decode is wrong.

**Mitigation path**: pre-count value arguments and mark those from the 15th as unsupported when the count exceeds 15 (or decode the packed tuple); add a 16-argument test.

**Mitigation (v3.3.0; re-verified 2026-10-15)**: `decodeAppCallArgs` pre-counts value arguments and, when there are more than 15, treats the 15th onward as a packed tuple (`unsupported` with an explanatory reason) instead of decoding slot 15 as a direct value. Unit-tested with 15- and 16-argument fixtures in `arc56.spec.ts`. Re-scored 2% → <1%.

---

### R-49 — Single-Member Permanent MBR Lock of the Safe's Spendable ALGO (Storage Griefing)

**Category**: Economic/Availability · **Severity if realized**: High · **5-Yr Probability**: <1% (was 8%) · **Residual Risk**: Low (was High) · **Status**: **Mitigated** (v3.4.0)
**Related Finding**: [H-01 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md) — PoC confirmed on LocalNet

Any member of any active group — including a group with `allowedActions = 0` and `adminPrivileges = 0`, the configuration the product recommends for automation/agent keys — can call `proposeTransactionGroup` and `appendTransactionGroupPayload` with `expiryRound = 2^64-1` and six ~1.8 KB chunks. The safe's app account pays the box MBR (**4,764,000 µALGO measured for one proposal**, ≈7 min-fee transactions for the attacker). Since v3.3.0 nobody else can cancel the live proposal; after the member is evicted (impossible if they are their group's sole member) it can be cancelled, but `pruneProposal` keeps the `Global.round > expiryRound` gate for `STATUS_CANCELLED` (R-41), so the boxes are never reclaimable, and approval boxes are never deleted at all (R-43). Repeating until the safe's balance equals its minimum balance leaves it unable to send ALGO; the admin-proposal variant is not blocked by `ADM_SET_PAUSED`.

**Why 8%**: the precondition is one hostile or compromised key anywhere in the safe. R-02 puts single-key compromise at 35% over five years and R-03 a malicious insider at 10%; agent keys, which this feature explicitly targets, typically have weaker custody than human signer keys. Against that, an attacker who gains a low-privilege key cannot steal, so the payoff is sabotage or extortion rather than theft, which fewer attackers pursue; and the defenders' pause/evict response bounds the *number* of proposals if they are watching. The attack is cheap (≈680× leverage), irreversible and needs no second signer, which keeps the estimate well above the sub-1% code-logic class. Severity High because the outcome is a permanent loss of custodied ALGO equal to the safe's free balance.

**Mitigation (2026-10-15, v3.4.0)**: items 1 and 2 below shipped — `expiryRound` is capped at `Global.round + 20,000,000` and cancelled proposals are prunable immediately; regression-tested. Re-scored 8% → <1% (a hostile member can still waste a bounded amount of MBR for at most ~1.8 years or until cancelled, and approval boxes still leak). Items 3–5 remain follow-ups.

**Original mitigation path**: (1) remove the past-expiry prune gate for `STATUS_CANCELLED` (cancellation is terminal and ledger-recorded); (2) cap `expiryRound - Global.round` at creation (reuse `MAX_COOLDOWN_ROUNDS`); (3) let `pruneProposal` delete caller-named approval boxes; (4) longer term, proposer-funded box MBR refunded on prune; (5) defence-in-depth: reject proposals from `allowedActions = 0` groups and bound `groupName`/`memberLabel` lengths. Items 1–3 shrink the program. Re-score to <1% once 1 and 2 ship with regression tests; proposer-funded MBR closes the entry.

**2026-12-23 update**: re-verified at committed code (`79db55d`); regression tests pass. Unchanged.

---

### R-50 — Live Proposals of a Dissolved Custodian Group Are Uncancellable by Non-Proposers

**Category**: Availability · **Severity if realized**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (v3.4.0)
**Related Finding**: [M-01 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md)

`ADM_DISSOLVE_CUSTODIAN` deletes the group and last-member boxes but leaves `ACTIVE`/`READY` proposals. `cancelProposal`'s stale path requires `isMember`, which can never be true again, and the 2026-07-12 M-02 group-gone waiver exists only in `pruneProposal`, which needs a terminal status. Only `proposal.proposer` (usually a protocol contract) can ever cancel, so those boxes are locked for good.

**Why <1%**: needs a custodian dissolution with live proposals outstanding; the custodian's own last member can cancel them before dissolving, and custodian groups are still rare. Bounded per proposal as R-49.

**Mitigation path**: treat a missing group box as stale in `cancelProposal` and waive the membership requirement in that case, mirroring `pruneProposal`; document "cancel outstanding proposals before dissolving".

**2026-12-23 update**: re-verified at committed code (`79db55d`); regression tests pass. Unchanged.

---

### R-51 — Unvalidated `groupType` in `bootstrapGroup`

**Category**: State Machine · **Severity if realized**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: **Mitigated** (v3.4.0)
**Related Finding**: [L-01 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md) — PoC confirmed

`_seedGroup` never asserts `groupType <= GT_CUSTODIAN`. A seed with `groupType = 2` executes as a standard group, counts toward `activePrivGroupCount`, escapes `_assertCustodianActions`, is replicated by `fetchSafeCloneConfig`/`deployClonedSafe`, yet `ADM_SET_PRIVILEGES` on it reverts forever (`groupType === GT_STANDARD` assert).

**Why <1%**: only the creator during bootstrap can set it, and no shipped tooling emits a value other than 0 or 1. Impact is a latent, migration-propagating state oddity rather than a loss.

**Mitigation path**: one assert in `_seedGroup`; reject unknown types in `fetchSafeCloneConfig`.

**2026-12-23 update**: re-verified at committed code (`79db55d`); regression tests pass. Unchanged.

---

### R-52 — Asset Destroy Rendered as "Reconfigure Asset"

**Category**: Integration/Client · **Severity if realized**: Medium · **5-Yr Probability**: 2% · **Residual Risk**: Low · **Status**: **Mitigated** (v3.4.0)
**Related Finding**: [L-02 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md)

Under go-algorand's apply rule an asset-config transaction with `ConfigAsset` set and zero-valued params is an asset **destroy**. `_stageAssetConfig` stages exactly the four role addresses for a reconfigure, so a payload with all four zero destroys the asset, while `algoSafeProposals.ts` labels every non-create acfg "Reconfigure asset" and does not show the roles.

**Why 2%**: needs a safe that manages an asset it created and still holds in full, plus a payload with all-zero roles (either a hostile proposer or an operator trying to "clear roles"). Rare, but the outcome is irreversible and the display is the only thing between the signer and it (R-22 class).

**Mitigation path**: detect all-zero roles and label "Destroy asset" with a warning; always render role addresses; document the protocol rule.

**2026-12-23 update**: the destroy label is present in committed code (`79db55d`), checked by reading. No automated test covers it. Unchanged.

---

### R-53 — Keyreg Inner Transactions Cannot Carry the Incentive-Eligibility Fee

**Category**: Economic · **Severity if realized**: Low · **5-Yr Probability**: 15% · **Residual Risk**: Low · **Status**: Open (product gap)
**Related Finding**: [I-01 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md)

`_stageKeyReg` sets `fee = 0` and `KeyRegTxn` has no fee field. Staking payouts require the online key registration to carry at least the protocol go-online fee, so a safe can participate in consensus but never earn block rewards.

**Why 15%**: this is the probability that an operator tries to stake a safe's treasury over five years and finds the rewards missing — a lost-yield incident, not a loss of principal. Treasury staking is a natural use of a custody contract, so the attempt is likely; the harm is bounded.

**Mitigation path**: add an optional fee field to `KeyRegTxn` passed to `setFee` (paid from the safe), or document the limitation.

---

### R-54 — Build Artifacts Depend on Checkout Line Endings

**Category**: Supply Chain · **Severity if realized**: Low · **5-Yr Probability**: 30% · **Residual Risk**: Low · **Status**: **Closed** (withdrawn: `.gitattributes` already forces LF)
**Related Finding**: [I-02 (2026-10-15)](./2026-10-15-audit-report-ai-claude-fable-5-1.md)

The compiler copies JSDoc into `"desc"` fields of the ARC-32/ARC-56 JSON and the generated client, so a rebuild on a checkout with different line endings produces a textual diff in six generated files. Bytecode and hashes are unaffected, but the "artifacts are up to date" expectation, the one-client-folder-per-commit rule and audit reproducibility become OS-dependent.

**Why 30%**: it already happened once; it will recur whenever a contributor or CI runner uses a different `core.autocrlf` setting. Severity Low because no bytecode or behaviour changes — the realistic cost is confusion and spurious diffs in review.

**Mitigation path**: `.gitattributes` with `*.ts text eol=lf` / `*.json text eol=lf`, or normalise line endings in `sync-versioned-client`.

---

### R-55 — Spending-Limit Bypass via App-Call Inflow and Close-Out

**Category**: Economic · **Severity if realized**: High · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated (v3.5.0)
**Related Finding**: [H-01 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md) — PoC confirmed on LocalNet

`_executeTransactionGroup` counts a close-out by the balance read in pass 1, before pass 2 runs any inner transaction. A proposal that first calls an app which pays the tracked asset to the safe, then closes that asset out, moves the inflow uncounted.

**Why 8%**: it needs a hostile proposal that reaches threshold, a group holding both app-call and transfer rights, and an external position that pays out to the safe. Key compromise is common (R-02, 35%), and 1-of-1 agent groups are an intended use, but the combination of rights and an external position narrows the exposure.

**Mitigation path**: reject a tracked close-out that follows a `TX_APP` entry in the same proposal (v3.5.0). Until then, do not combine these rights on a group that relies on its limit. Re-score to <1% once fixed with a regression test.

**2026-12-24 update**: fixed in v3.5.0 ([#25](https://github.com/ludovit-scholtz/algo-safe/pull/25)). A tracked close-out is rejected after an app call in the same proposal, with regression tests. Safes older than v3.5.0 remain exposed until they are migrated.

---

### R-56 — Repeated Upgrade Strands the Original Treasury Address

**Category**: Upgrade/Migration · **Severity if realized**: Medium · **5-Yr Probability**: 2% · **Residual Risk**: Low · **Status**: Mitigated
**Related Finding**: [M-01 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md) — PoC and recovery confirmed on LocalNet

Funds stay at the first safe's address after an upgrade, but the successor's registry never records that address. The next upgrade leaves it rekeyed to a safe that has rekeyed itself away and can no longer send inner transactions. The treasury is frozen until governance on both safes carries out a recovery sequence. Rated Medium, as in the finding, because recovery works and needs the signers who have just approved the second upgrade. If those signers can no longer reach their threshold, treat it as High.

**Why 20%**: no attacker or mistake is needed, only two upgrades with current tooling. The contract has shipped several security releases this year, so a second upgrade within five years is likely for an active safe. The estimate allows for a prompt off-chain fix.

**Mitigation path**: add the source safe's address in `fetchSafeCloneConfig`; warn about unregistered rekeyed accounts before migrating; document recovery; add a two-upgrade test. Re-score to 2% once released, since safes already upgraded once must still be corrected.

**2026-12-24 update**: fixed off-chain ([#22](https://github.com/ludovit-scholtz/algo-safe/pull/22)). A clone registers the source safe, the migration plan warns about addresses the new safe lacks, and a test covers two consecutive upgrades. Safes that were already upgraded once must still register the first address.

---

### R-57 — Rekeyed-Address Registry Form Broken on Modern Safes

**Category**: Integration/Client · **Severity if realized**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated
**Related Finding**: [L-01 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md) — confirmed on LocalNet

`algoSafeMigration.ts` encodes `AdminChange` with 14 fields; contracts since v2.0.0 expect 15. Every add or remove attempt throws.

**Why 40%**: anyone who uses the form on a modern safe hits it. The estimate reflects how many operators use rekeyed addresses at all. The failure is loud and loses nothing directly. Residual risk is Medium because it blocks the workaround for R-56.

**Mitigation path**: share one version-aware tuple helper and test registry changes end to end.

**2026-12-24 update**: fixed ([#23](https://github.com/ludovit-scholtz/algo-safe/pull/23)) with one version-aware helper for admin changes. A Playwright test adds and removes an address through the frontend service; CI does not run it.

---

### R-58 — Reactivated Group Revives Approved Proposals

**Category**: State Machine · **Severity if realized**: Low · **5-Yr Probability**: <1% · **Residual Risk**: Low · **Status**: Mitigated (v3.6.1)
**Related Finding**: [L-02 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md) — PoC confirmed on LocalNet

Deactivating a group blocks execution but leaves approvals valid. When the group is reactivated, an old proposal that had reached its threshold can be executed by anyone until it expires.

**Why 3%**: it needs a contested, already-approved proposal, a deactivation, and a reactivation before expiry without removing the offending member. The frontend's default expiry of about 2,000 rounds makes that window short for ordinary proposals; an attacker can choose a longer one.

**Mitigation path**: bump `membershipEpoch` on deactivation (v3.5.0). Until then, remove the member before reactivating; if that would leave fewer members than the threshold, add a replacement first or keep the group disabled until its proposals expire.

**2026-12-24 update**: fixed in v3.6.0 ([#27](https://github.com/ludovit-scholtz/algo-safe/pull/27)); v3.6.1 ([#29](https://github.com/ludovit-scholtz/algo-safe/pull/29)) behaves the same and passes the CI scan. Revoking and later restoring privileges, allowed actions or a threshold can still make an old proposal executable again. That is documented, not changed. Older safes need a migration.

---

### R-59 — x402 Client Tied to a Pre-Audit Contract Version

**Category**: Integration/Client · **Severity if realized**: Low · **5-Yr Probability**: 3% · **Residual Risk**: Low · **Status**: Partially Mitigated
**Related Finding**: [L-03 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md)

The client pays through `proposeAssetTransfer`, which exists only in client `ebd1cf10…` from June 2026. Using it means keeping funds in a contract without any audit remediation. It also sets a fixed 0.4 ALGO fee per payment.

**Why 10%**: the client is a demo, which limits funded use. Agent payments are a headline use case, though, so some operators may copy it as is.

**Mitigation path**: move to `proposeTransactionGroup`, derive fees from simulation, and require an explicit safe configuration.

**2026-12-24 update**: the client was rewritten for the current contract, with an explicit safe configuration and a fee cap ([#28](https://github.com/ludovit-scholtz/algo-safe/pull/28)). It has LocalNet tests, but was not tried with the hosted facilitator or on TestNet or MainNet.

---

### R-60 — Upgrade Omits Custodian Guards and Renumbers Groups

**Category**: Upgrade/Migration · **Severity if realized**: Low · **5-Yr Probability**: 8% · **Residual Risk**: Low · **Status**: Partially Mitigated
**Related Finding**: [L-04 (2026-12-23)](./2026-12-23-audit-report-ai-claude-opus-5-6.md) — PoC confirmed on LocalNet

Cloned custodian groups have no guards, so they cannot move funds until an admin recreates them. Group IDs shift when inactive or dissolved groups are skipped.

**Why 15%**: it affects any upgraded safe that has custodians or retired groups. Both effects fail closed, so the usual cost is an interruption.

**Mitigation path**: include guards and the ID mapping in the clone configuration and show both in the upgrade UI.

**2026-12-24 update**: the upgrade page lists allowances that are not copied and groups that get a new number ([#31](https://github.com/ludovit-scholtz/algo-safe/pull/31)). Guards are not copied automatically, because that could restore an allowance that was already spent or revoked.

---

## Change Log

| Date | Change | Audit Reference |
|---|---|---|
| 2026-07-07 | Initial registry created (32 risks) alongside a fresh, independent audit pass | `2026-07-07-audit-report-ai-claude-sonnet-5.md` |
| 2026-07-07 | Same-day remediation: R-01, R-06, R-07, R-08, R-15 re-scored from Open to Mitigated after H-01/M-01/M-02/M-03/L-01 were fixed in `contract.algo.ts` v1.7.0 (working tree, not yet committed) with regression tests added for each. R-05's confidence note updated (its only identified non-zero path, R-06, is now closed). | `2026-07-07-audit-report-ai-claude-sonnet-5.md` "Remediation Update" section |
| 2026-07-07 | Independent follow-up audit against commit `4cdbbe5` (the fixes above, now committed to `main`). R-01, R-06, R-07, R-08, R-15 mitigation-path notes updated to remove "not yet committed" and cite independent re-verification of each fix against its regression test. Two new risks added: R-33 (`CLAUDE.md`/`PRODUCT-DESCRIPTION.md` stale relative to the v1.7.0 `approveProposal`/`ADM_SET_PAUSED` breaking change) and R-34 (off-chain keyreg `online` mapping misclassifies a standard "go offline" registration). Header "Reviewed against commit" updated to `4cdbbe5`. | `2026-07-07-audit-report-ai-claude-sonnet-5-v2.md` |
| 2026-07-07 | Same-day remediation of the v2 audit's findings: R-34 re-scored Open → Mitigated (keyreg `online` mapping fixed, round-trip regression test added); R-33 re-scored Open → Partially Mitigated at 10% (the specific v1.7.0 doc gap closed in `CLAUDE.md`/`PRODUCT-DESCRIPTION.md`, structural recurrence risk remains pending a CI doc-sync check). L-01 (v2) also fixed: `appendTransactionGroupPayload` gained the expiry check, shipping as `contract.algo.ts` v1.8.0 (approval hash `d66a4b63...7d10`), 65/65 tests passing. All fixes in the working tree, not yet committed. | `2026-07-07-audit-report-ai-claude-sonnet-5-v2.md` "Remediation Update" section |
| 2026-07-12 | Claude Sonnet 4.6 audit of commit `76d86186` (v2.0.0 Custodian Groups). R-25 re-scored from Monitoring/20%/Medium → **Open/85%/High** (program at 5-byte margin, effectively zero headroom). Three new risks added: R-35 (member box MBR after dissolution, Medium), R-36 (proposal box MBR after dissolution, Medium), R-37 (threshold=0 allowed, Low). All prior R-01 through R-34 risks re-verified: no regressions found. R-33 (documentation lag) confirmed Partially Mitigated — v2.0.0 IS documented in CLAUDE.md. 69/69 tests passed. | `2026-07-12-audit-report-ai-claude-sonnet-4-6.md` |
| 2026-07-12 | Same-day remediation of the audit's findings, shipping as contract **v3.0.0** (working tree, not yet committed). C-01/R-25: size-reduction pass (getters removed, bootstrap consolidated, payload validation externalised to the hash-pinned immutable `AlgoSafeTxnValidator` library contract) → approval program 6,968/8,192 bytes; CI size gate added at 7,800 bytes; R-25 re-scored Open/85%/High → **Mitigated/15%/Low**. M-01/R-35: dissolution now deletes the last member box (requires memberCount==1 + named memberAddr) → **Mitigated**. M-02/R-36: `pruneProposal` membership check waived once the group box is gone → **Mitigated**. L-01/R-37: threshold lower bounds added in `ADM_CHANGE_THRESHOLD` and `_createGroup` → **Mitigated**. L-02: zero-address guard added to `_adminAddMember`. I-01: five new custodian e2e scenarios added (ASA guard transfer, ALGO and ASA close-out live-balance accounting, guard update, multi-payment compounding) plus M-01/M-02/L-01/L-02 regressions; 76/76 tests passing. | `2026-07-12-audit-report-ai-claude-sonnet-4-6.md` §7 |
| 2026-07-12 | Claude Fable 5 audit of commit `d2baaab` (v3.0.0, now **committed to `main`**). Independently re-verified at the committed code: R-25 Mitigated (6,968/8,192 bytes, CI gate active), R-35/R-36/R-37 Mitigated (fixes committed, regression tests passing), validator hash pin sound (on-chain assert matches `0dd69234…`), all codecs/constants in sync, full suite passing on LocalNet. R-33 **recurred** with v3.0.0 (`PRODUCT-DESCRIPTION.md` still documents the removed getters, no validator coverage) — re-scored 10% → 15%, Status → Open ([M-02]). Three new risks: R-38 (custodian guards don't bound `ACT_APPL`/`ACT_ACFG`, Medium residual, [M-01]), R-39 (validator pinning/deployment surface, Low residual, Partially Mitigated), R-40 (residual zero-address gaps in `_createGroup`/`ADM_ADD_REKEYED_ADDR`, Low, [L-01]/[L-02]). All other entries re-reviewed: no further changes. | `2026-07-12-audit-report-ai-claude-fable-5.md` |
| 2026-07-16 | Claude Fable 5 audit of commit `c0ef2e2` (**v3.1.0 now committed to `main`**). All v3.1.0 remediations independently re-verified at the committed code with their regression tests (89/89 tests pass on LocalNet; approval program 7,043/8,192 bytes; one new `clients/0ec5f000…/` folder; bytecode hashes match the registry). R-38 and R-40 entry headers normalized to **Mitigated/<1%** (matching their 2026-07-13 mitigation notes). R-39 updated: pin-rejection test committed; `VALIDATOR_DEPLOYMENTS` still placeholder-only → stays Partially Mitigated. R-33 confirmed Partially Mitigated at 12% — v3.1.0 docs are in sync (CLAUDE.md bullet + PRODUCT-DESCRIPTION validator section), CI doc-sync check still absent. Three new risks: **R-41** (terminal proposals with far-future `FAR_EXPIRY` can never be pruned — permanent MBR loss via the documented default pattern, Medium, [M-01]), **R-42** (custodian 0-amount transfers bypass guard gating — ungoverned ASA opt-ins/MBR griefing, Low, [L-01]), **R-43** (10,000-box enumeration cap vs. unbounded approval-box growth breaks migration/UI at scale, Low residual, [L-02]). All other entries re-reviewed: no further changes. | `2026-07-16-audit-report-ai-claude-fable-5.md` |
| 2026-07-13 | Same-session remediation of the Fable-5 findings, shipping as contract **v3.1.0** (working tree, not yet committed; approval hash `0ec5f000…`, 7,043/8,192 bytes, CI size gate green). R-38/M-01 → **Mitigated** (custodian `allowedActions` restricted to pay/axfer via shared `_assertCustodianActions` at all three write paths). R-40/L-01/L-02 → **Mitigated** (zero-address asserts in `_createGroup` and `ADM_ADD_REKEYED_ADDR`; `buildMigrationRekeyPayload` throws on zero). R-33/M-02 → **Partially Mitigated** at 12% (`PRODUCT-DESCRIPTION.md` updated for the v3.0.0 read-surface + validator architecture; `CLAUDE.md` gained the v3.1.0 bullet; structural recurrence risk persists pending a CI doc-sync check). R-39 pin-rejection e2e test added (still Partially Mitigated pending `VALIDATOR_DEPLOYMENTS` population). I-01 bitmask bounds added to `_createGroup`. 89/89 contract tests pass on LocalNet (5 new Fable-5 regression tests). Frontend: asset-guard management, member removal, custodian creation, and a safe-wide pause control added; `getClient` return type narrowed to fix a TS2590 union-complexity break the new client version triggered; 3 new Playwright governance tests. | `2026-07-12-audit-report-ai-claude-fable-5.md` §Remediation |
| 2026-07-16 | Same-day remediation of the 2026-07-16 Fable-5 findings, shipping as contract **v3.2.0** (working tree, not yet committed; approval hash `3f8d0cb0…`, 7,054/8,192 bytes, CI size gate green). R-41/M-01 → **Mitigated** (`pruneProposal` no longer requires past-expiry for `STATUS_EXECUTED` proposals; `STATUS_CANCELLED` retains the gate as a deliberate retention window; `FAR_EXPIRY` re-documented as test-only in README/`constants.ts`). R-42/L-01 → **Mitigated** (`_deductFromGuard` asserts guard existence before its zero-amount early return, closing the ungoverned-opt-in gap; `PRODUCT-DESCRIPTION.md` updated). R-43/L-02 → **Partially Mitigated** at 3% (box-enumeration helpers in `on-chain.ts`/`migration.ts` now throw a clear error on a request that exactly fills the non-paginated cap instead of risking silent truncation; `fetchSafeCloneConfig` cross-checks enumerated member count against on-chain `memberCount`; indexer pagination remains a follow-up). I-01: `algosdkTxnsToSafeTxnGroup` now throws on `nonParticipation: true` instead of silently downgrading to go-offline. I-02: `CLAUDE.md`/`PRODUCT-DESCRIPTION.md` epoch-invalidation wording corrected ("re-created", not "re-approved"). I-03: `fetchSafeCloneConfig` masks a cloned custodian group's `allowedActions` to `ACT_PAY|ACT_AXFER` with a logged warning, preventing the mid-migration `_seedGroup` revert on a pre-v3.1.0 custodian. 93/93 contract tests pass on LocalNet (4 new regressions); frontend `tsc --noEmit` and Jest suites pass unchanged (no frontend code changes required — `fetchSafeCloneConfig`/`algosdkTxnsToSafeTxnGroup` callers already handle thrown errors). | `2026-07-16-audit-report-ai-claude-fable-5.md` §Remediation |
| 2026-10-14 | Claude Sonnet 5.5 audit of commit `9859b30` (contract unchanged at **v3.2.0**; `git diff 7a8e8ec HEAD` shows no change under `smart_contracts/`). Fresh `pnpm build` (7,054/8,192 bytes, gate green, approval hash `3f8d0cb0…` unchanged) and `pnpm test` (**123/123** pass across 6 files on LocalNet). All earlier entries re-reviewed against the live code: no regressions; R-05, R-09, R-11–R-13, R-35–R-42 re-verified Mitigated; R-25 margin now 1,138 bytes. Five new risks: **R-44** (any single group member can cancel any pending/READY proposal — minority veto, Medium, [M-01], PoC confirmed), **R-45** (unbounded bitmasks on `ADM_SET_POLICY`/`ADM_SET_PRIVILEGES` and unknown `changeType` acting as pause, Low, [L-01]/[I-01], PoC confirmed), **R-46** (`assetSender` clawback silently dropped by `algosdkTxnsToSafeTxnGroup`, Low, [L-02]), **R-47** (ARC-56 "verified" trust anchor: unauthenticated registry, 4-byte selector, mutable `:latest` image, Medium, [L-04]), **R-48** (ARC-4 15-argument packing decode error, Low, [L-03]). Notes on existing entries: R-02/R-03 mitigation assumptions ("a single compromised key cannot act alone above a threshold >1") hold for spending but not for blocking — see R-44. R-22 (frontend misrepresentation) is partly addressed by the new ARC-56 decoding but see R-47/R-48 for its new failure modes; kept at 15%/Open. R-33 unchanged at 12%: new minor staleness (`CLAUDE.md` ~6,970-byte figure, `AI-AUDIT-INSTRUCTIONS.md` getter references) noted in [I-03]. R-39 unchanged (`VALIDATOR_DEPLOYMENTS` still `0n` placeholders). R-43 unchanged. | `2026-10-14-audit-report-ai-claude-sonnet-5-5.md` |
| 2026-10-15 | Claude Fable 5.1 audit of commit `a651740` (**v3.3.0 committed**; approval hash `b096f50b…`, 7,166/8,192 bytes, gate green, one new client folder). Fresh `pnpm build` + `pnpm test`: **133/133** pass across 6 files on LocalNet. All v3.3.0 remediations re-verified at the committed code with their regression tests: R-44, R-45, R-46, R-48 → **Mitigated/<1%**; R-47 stays Partially Mitigated/6% (spec-bytecode binding landed, image digest pin pending). **R-41 re-opened to Partially Mitigated/2%**: the retained `STATUS_CANCELLED` prune gate is the permanence mechanism of the new High finding. Six new risks: **R-49** (any single member, even in a zero-privilege agent group, permanently locks the safe's spendable ALGO in unprunable box MBR via a never-expiring proposal — High, 8%, [H-01], PoC: 4,764,000 µALGO locked per proposal, cancel blocked for non-proposers, prune rejected after eviction), **R-50** (dissolved-group live proposals uncancellable, Low, [M-01]), **R-51** (unvalidated seed `groupType`, Low, [L-01], PoC), **R-52** (asset destroy rendered as reconfigure, Medium severity/2%, [L-02]), **R-53** (keyreg fee 0 blocks incentive eligibility, Low/15%, [I-01]), **R-54** (line-ending-dependent artifacts, Low/30%, [I-02]). Notes added to R-02/R-03 (single-key consequence set widened by R-49), R-22 (R-52 instance), R-25 (7,166 bytes), R-33 (stale getter references in `CLAUDE.md`, `version.ts` return value misdocumented, `PRODUCT-DESCRIPTION.md` prune/cancel wording; kept 12%), R-43 (approval-box leak tied into the R-49 fix). R-39 unchanged. | `2026-10-15-audit-report-ai-claude-fable-5-1.md` |
| 2026-10-15 | Same-day remediation of the Fable 5.1 findings, shipping as contract **v3.4.0** (approval hash `5b99b749…`, 7,171/8,192 bytes, gate green). R-49/H-01 → **Mitigated/<1%** (`expiryRound` capped at 20,000,000 rounds; cancelled proposals prunable immediately), R-41 → **Mitigated/<1%**, R-50/M-01 → **Mitigated** (missing group = stale for cancel), R-51/L-01 → **Mitigated** (`groupType` bound), R-52/L-02 → **Mitigated** (frontend labels asset destroy). R-54 → **Closed** (withdrawn: `.gitattributes` already forces LF). R-53 stays Open (product gap). Follow-ups: prune of approval boxes, proposer-funded MBR. | `2026-10-15-audit-report-ai-claude-fable-5-1.md` §Remediation |
| 2026-12-23 | Claude Opus 5.6 audit of commit `79db55d` (contract unchanged at **v3.4.0**, approval hash `5b99b749…`, 7,171/8,192 bytes). Fresh build and `pnpm test`: **138/138** pass on LocalNet. v3.4.0 remediations (R-41, R-49, R-50, R-51) verified at the committed code with their tests; R-52 verified by reading only. **R-09 re-opened** (<1% → 8%): close-outs do not count inflows from the same proposal. R-18 10% → 12%, R-20 8% → 10%, R-26 15% → 25%. Six new risks: **R-55** (limit bypass, High), **R-56** (repeated upgrade strands treasury, Medium), **R-57** (registry form broken), **R-58** (reactivation revives proposals), **R-59** (x402 client on legacy contract), **R-60** (guards not cloned). Notes added to R-25, R-28 and R-33, scores unchanged. Other Open, Partially Mitigated and Monitoring entries keep their scores; operational, regulatory and industry-wide entries were re-read, not re-investigated. | `2026-12-23-audit-report-ai-claude-opus-5-6.md` |
| 2026-12-24 | Remediation of the 2026-12-23 findings, shipped in contracts v3.5.0 to **v3.7.0** (approval hash `bc204fa9…`, 7,222 bytes) and off-chain changes. R-09 and R-55 → **Mitigated/<1%**, R-56 → **Mitigated/2%**, R-57 and R-58 → **Mitigated/<1%**, R-59 → **Partially Mitigated/3%**, R-60 → **Partially Mitigated/8%**. R-18 back to 10%/Medium, R-20 back to 8% and Partially Mitigated. R-26, R-28 and R-33 updated, scores unchanged. Contract fixes reach existing safes only by migration. | `2026-12-23-audit-report-ai-claude-opus-5-6.md` §Remediation |
