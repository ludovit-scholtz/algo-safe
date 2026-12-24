# Algo Safe — Security Audit Report

## 1. Audit Metadata

**AI Model**: Claude Opus 5.6 (claude-opus-5-6)
**Provider**: Anthropic
**Audit Date**: 2026-12-23
**Commit Hash**: `79db55d233f73669a54174eaa0fb1ee2bd1934db`
**Commit Date**: 2026-12-23T17:23:27+01:00
**Previous audit**: [2026-10-15 Claude Fable 5.1](./2026-10-15-audit-report-ai-claude-fable-5-1.md) (contract v3.3.0, remediated the same day as v3.4.0)

### Contract Bytecode Hashes

From `pnpm run compute-bytecode-hashes` after a fresh `pnpm build`:

**AlgoSafe** (`smart_contracts/algo_safe/contract.algo.ts`):
- **Approval Program SHA256**: `5b99b7491bc8448245d5eb83f1f80558c3b20141dcad958f87f2819441af526e` (7,171 bytes)
- **Clear Program SHA256**: `ed90f0d2da1f1d1abd773c45230651a292a90edbc12a7bf859a493a12a640ce7`

**AlgoSafeTxnValidator** (`smart_contracts/algo_safe_validator/contract.algo.ts`):
- **Pinned approval SHA256**: `0dd692344f80e7d5770f47bcde26c31eaaf24d45b5d177dfcbc7241742e188b1` (reported up to date by the build)

**CONTRACT_VERSION**: `BIATEC-ALGO-SAFE-v3.4.0` (`contract.algo.ts:154`). The contract source, validator, `src/` and `clients/` are unchanged since `0e6e9e2`, the commit that shipped v3.4.0. That commit bumped the version and added exactly one client folder (20 in total), so the contract-change workflow was followed. This commit needed no bump.

### Build and Test Execution

| Check | Result |
|---|---|
| `pnpm build` (contracts) | Exit 0. 7,171 bytes; gate 7,800; margin to 8,192 is 1,021 bytes. No working-tree diff. |
| `pnpm test` (contracts, LocalNet, algod 5.1.2) | **6 files passed, 138 tests passed, 0 failed**, 191 s |
| Frontend `jest` | 5 suites, 101 tests passed |
| Frontend and x402-client `tsc --noEmit` | Both exit 0 |
| `pnpm audit` | Contracts: 4 moderate, 1 low. Workspace root: 1 high, 5 moderate, 1 low. See [I-02]. |
| PoC specs (temporary, deleted afterwards) | All confirmed. See §4 and Appendix A. |

---

## 2. Executive Summary

The commit under review is a dependency upgrade plus frontend and x402 client changes. The contract bytecode is identical to v3.4.0. This is the first audit of v3.4.0 as committed code, and its remediations hold.

**Findings: 0 Critical, 1 High, 1 Medium, 4 Low, 4 Informational.** This commit introduced [I-04] and part of [I-02], where it raised the x402 requirements without updating every lockfile. No contract, High, Medium or Low finding is new in it; the High and Medium findings were missed by earlier audits.

- **[H-01] Spending limits can be bypassed by pulling assets in and closing them out in one proposal.** A group holding both `ACT_APPL` and `ACT_AXFER` can withdraw an asset from an external app and sweep it to any address in the same proposal. The limit counts the balance from *before* the withdrawal. In the PoC, a group limited to 50 units a day moved 1,000 and its recorded usage stayed at 0.
- **[M-01] A second safe upgrade leaves the treasury address behind, frozen.** Upgrading does not move funds: they stay at the first safe's address. That address is never registered in the successor, so the next upgrade skips it. Neither the old nor the new safe can then spend from it. **The PoC also confirmed a recovery procedure, so this is a freeze, not a loss.**
- **[L-01]** The frontend's rekeyed-address registry form throws on every safe since v2.0.0. That registry is what tells an upgrade which addresses to move.
- **[L-02]** Reactivating a disabled group revives its old, already-approved proposals.
- **[L-03]** The x402 client can only pay from a contract version that predates all audit fixes, and it spends a fixed 0.4 ALGO in fees per payment.
- **[L-04]** An upgrade silently drops custodian asset guards and can renumber groups.

**Until H-01 is fixed**, do not give one group both `ACT_APPL` and `ACT_AXFER`/`ACT_PAY` if you rely on its spending limit. **Until M-01 is fixed**, register the old safe's address in the new safe before upgrading a second time.

---

## Remediation Update (2026-12-24, contract v3.7.0)

All ten findings have been worked through, each with its own issue and pull request. The rest of this report describes commit `79db55d` as it was audited.

| Finding | Issue | Pull request | Result |
|---|---|---|---|
| [H-01] | [#24](https://github.com/ludovit-scholtz/algo-safe/issues/24) | [#25](https://github.com/ludovit-scholtz/algo-safe/pull/25) | **Fixed**, contract v3.5.0. A tracked close-out is rejected when an app call comes before it in the same proposal. |
| [M-01] | [#13](https://github.com/ludovit-scholtz/algo-safe/issues/13) | [#22](https://github.com/ludovit-scholtz/algo-safe/pull/22) | **Fixed** off-chain. The new safe registers the old safe's address, and the upgrade page warns about addresses that a migration would leave behind. One migration proposal can move 4 external addresses, not 15 as this report assumes; `planMigrationRekey` splits longer lists. |
| [L-01] | [#14](https://github.com/ludovit-scholtz/algo-safe/issues/14) | [#23](https://github.com/ludovit-scholtz/algo-safe/pull/23) | **Fixed.** The registry form works on current safes. |
| [L-02] | [#15](https://github.com/ludovit-scholtz/algo-safe/issues/15) | [#27](https://github.com/ludovit-scholtz/algo-safe/pull/27), [#29](https://github.com/ludovit-scholtz/algo-safe/pull/29) | **Fixed**, contract v3.6.0 and v3.6.1. Deactivating a group cancels its pending approvals for good. |
| [L-03] | [#16](https://github.com/ludovit-scholtz/algo-safe/issues/16) | [#28](https://github.com/ludovit-scholtz/algo-safe/pull/28) | **Fixed.** The x402 client uses the current contract, an explicit safe configuration and a fee cap. |
| [L-04] | [#17](https://github.com/ludovit-scholtz/algo-safe/issues/17) | [#31](https://github.com/ludovit-scholtz/algo-safe/pull/31) | **Partly fixed.** The upgrade page lists the custodian allowances that are not copied and the groups that get a new number. Admins still set the guards on the new safe themselves. Copying them automatically could restore allowances that were already spent or revoked. |
| [I-01] | [#18](https://github.com/ludovit-scholtz/algo-safe/issues/18) | [#32](https://github.com/ludovit-scholtz/algo-safe/pull/32) | **Fixed**, contract v3.7.0. An app call can reference 8 accounts, but a payload with that many executes only in a group with another app call that makes some of them available. Larger arguments and access lists remain unsupported. |
| [I-02] | [#19](https://github.com/ludovit-scholtz/algo-safe/issues/19) | [#30](https://github.com/ludovit-scholtz/algo-safe/pull/30) | **Partly fixed.** Three advisories remain. `decode-uri-component` (1 high, 1 moderate) is patched only in an ESM release that WalletConnect v1 cannot load. The fixed `elliptic` version (low) is not on npm. |
| [I-03] | [#20](https://github.com/ludovit-scholtz/algo-safe/issues/20) | [#34](https://github.com/ludovit-scholtz/algo-safe/pull/34) | **Fixed.** |
| [I-04] | [#21](https://github.com/ludovit-scholtz/algo-safe/issues/21) | [#26](https://github.com/ludovit-scholtz/algo-safe/pull/26) | **Fixed.** |

**Released contract**: v3.7.0, approval hash `bc204fa9250243b996cf08373335d1f8976563347fa94cc821069ba7966c9e11`, 7,222 bytes. All 148 contract tests pass on LocalNet.

**What operators need to do**

- Deployed safes cannot be changed. The fixes for [H-01] and [L-02] apply only after migrating to a new safe. Until then, do not combine app-call and transfer rights on a group that relies on its spending limit, and remove a suspect member before reactivating a disabled group. The contract refuses a removal that would leave fewer members than the threshold. In that case, add a replacement member first, or keep the group disabled until its old proposals expire.
- A safe that was already upgraded once must register the first safe's address before its next upgrade. The upgrade page warns about it if the network has an indexer.

**Known limitations**

- v3.6.0 was merged although its contracts CI had failed: the TEAL scan was killed on every run. v3.6.1 behaves the same and passes the scan.
- The x402 client was tested on LocalNet with this repository's facilitator, before the final changes to its fee calculation. The hosted facilitator, TestNet and MainNet were not tested.
- The buttons and forms of the upgrade and signer group pages have no automated test. The Playwright test calls the functions behind the upgrade page, opens the page only to check the address list, and does not run in CI.
- Publishing the `algo-safe` npm package fails with E404 on every merge, so package users miss far more than these fixes. The `latest` tag (1.1.0-build.27, 2026-07-06) deploys contract v1.2.0, and `next` (1.1.0-build.39, 2026-07-19) deploys v3.2.0. Neither contains the remediations of the two October audits.
- Follow-up [#33](https://github.com/ludovit-scholtz/algo-safe/issues/33): approvers of a guard proposal could not see its custodian, asset or amount. Fixed after the audit.

---

## 3. Scope and Methodology

**Read in full**: `contract.algo.ts` (1,551 lines), the validator, `shared/types.ts`, and `src/` files `safe-tx.ts`, `version.ts`, `validator.ts`, `constants.ts`, `admin.ts`, `on-chain.ts`, `migration.ts`.

**Reviewed for this commit's changes**: frontend `peraDiscover.ts`, `App.tsx`, `vite.config.ts`; the x402 client scheme.

**Reviewed in part**: frontend `algoSafeMigration.ts`, `SafeUpgradePage.tsx`, `algoSafeGovernance.ts`; x402 facilitator and shop sources; compiled TEAL for inner-transaction fee fields only.

**Method**: the checklist in `AI-AUDIT-INSTRUCTIONS.md`, followed by an adversarial read focused on inner-transaction ordering and on repeated migrations. Each non-trivial hypothesis was run on LocalNet. Protocol behaviour was checked against go-algorand source, and the live consensus version was read from public MainNet and TestNet nodes.

**Not covered**: full TEAL review, browser testing of Pera Discover, live x402 payments, the hosted ARC-56 registry image, and the content of `AGENTS.md`. The existing frontend Playwright suite was not run.

---

## 4. Findings

### [H-01] App-Call Inflow Followed by a Close-Out Bypasses the Spending Limit

**Severity**: High
**Status**: Fixed in v3.5.0 ([#25](https://github.com/ludovit-scholtz/algo-safe/pull/25))
**Component**: AlgoSafe
**File**: `smart_contracts/algo_safe/contract.algo.ts:986-1003` (accounting), `:1012-1039` (submission)

**Description**:
Execution has two passes. Pass 1 validates every entry and counts spending. Pass 2 submits the inner transactions. For a close-out, pass 1 counts the sender's live balance, because a close-out sweeps everything.

That balance is read before any inner transaction runs. If an earlier entry in the same proposal is an app call that sends the tracked asset to the safe, the close-out sweeps the incoming amount as well, but the limit never sees it.

The 2026-07-06 v3 audit ([I-05]) considered close-outs in multi-entry batches and concluded the tally can over-count but never under-count. That holds for outflows. It does not hold for inflows from app calls.

**Preconditions**:
- The executing group holds `ACT_APPL` and `ACT_AXFER`, and its limit tracks the asset being moved.
- Some external app will pay that asset to the safe when the safe calls it, such as a vault, lending pool or escrow.
- The group's normal approval threshold is met. For a 1-of-1 agent group, that is one key.

The same logic applies to ALGO closed out from an external address rekeyed to the safe. That variant was not executed. The safe's own ALGO cannot be closed out, because its boxes hold minimum balance.

Custodian groups are **not** affected: they cannot make app calls, and every transfer they make is charged to a guard.

**Impact**:
The daily and monthly limits stop bounding the group. The amount at risk is whatever external apps will release to the safe in one call. This goes further than the known trust granted by `ACT_APPL` (R-18): the called app can be entirely honest and pay only the safe, and the limit still fails. Spending limits are the main control on automation keys, so a compromised agent key could drain a protocol position in one proposal.

**Proof of Concept** (LocalNet, passes):
```typescript
// Group 2: 1-of-1 agent, ACT_APPL | ACT_AXFER, limitAssetId = asset, dailyLimit = 50.
// A vault app holds 1,000 units and pays them to whoever calls it.
[ appCall(vault, 'withdraw'), axfer(asset, attacker, 1000) ]
//   control: reverts with 'daily limit exceeded'
[ appCall(vault, 'withdraw'), axfer(asset, attacker, 0, closeTo: attacker) ]
//   succeeds: attacker receives 1,000; group.dailyUsage === 0
```

**Recommendation**:
1. In pass 1, record when a `TX_APP` entry has been seen. Reject a later entry that is a close-out of the tracked asset:
   ```typescript
   if (entry.txType === TX_APP) { sawApp = true; /* validate as today */ }
   // inside the tracked, hasClose branch:
   assert(!sawApp, 'close-out after app call')
   ```
   A close-out placed *before* the app call stays correct. Legitimate users can withdraw and close out in two proposals. The check is small and the program has 629 bytes left under the size gate.
2. Ship it as v3.5.0 with one new client folder. Existing safes only benefit after migrating, so fix [M-01] first or in the same release.
3. Add the PoC and its control case as regression tests.

---

### [M-01] A Second Upgrade Strands the Original Treasury Address

**Severity**: Medium (freezes the whole treasury; recoverable)
**Status**: Fixed off-chain ([#22](https://github.com/ludovit-scholtz/algo-safe/pull/22))
**Component**: Migration library and frontend upgrade flow
**File**: `projects/algo-safe-contracts/src/migration.ts:145-226, 257-306, 314-329`; `projects/algo-safe-frontend/src/services/algoSafeMigration.ts` (`upgradeSafeToLatest`, `proposeMigrationRekey`)

**Description**:
An upgrade moves *control*, not funds. After upgrading safe S1 to S2, the money still sits at S1's address, which is now rekeyed to S2.

`fetchSafeCloneConfig` copies only the entries already in S1's registry. It does not add S1's own address, so S2 has no record that it controls the treasury address.

When S2 is later upgraded to S3, `buildMigrationRekeyPayload` moves the registered addresses and S2 itself. S1 is left behind, and nobody can use it:

- **S3 cannot spend from it.** It is still rekeyed to S2.
- **S2 cannot either.** S2's own account now answers to S3. The AVM rejects any inner transaction whose sender is not authorised by the calling app (`authorizedSender` in go-algorand `eval.go`). Since v3.0.0 the safe calls the validator from its own account, so S2 fails before it reaches the payment.

Any other address rekeyed to the safe but missing from the registry is stranded the same way, even on a first upgrade.

**Impact**:
The entire treasury becomes unusable after following the documented upgrade flow twice. Nothing warns the operator. `PRODUCT-DESCRIPTION.md` says that after cut-over "the new contract controls every address", which is untrue here. No attacker is needed.

**Proof of Concept** (LocalNet, passes; library helpers used unmodified):

| Step | Result |
|---|---|
| S1 → S2, then S2 pays from S1's address | Works |
| S2 → S3 | Rekeys S2 only. S1 still answers to S2. |
| S3 pays from S1's address | Fails: `unauthorized` |
| S2 pays from S1's address | Fails: `unauthorized` |
| S2 rekeys S1's address to S3 | Fails: `unauthorized` |

**Recovery** (confirmed on LocalNet):
1. On S3, execute a rekey with sender S2's address and target S2's address. This gives S2 control of itself again.
2. On S2, execute one proposal with two rekeys: S1's address to S3, then S2 itself to S3.
3. S3 can now spend from S1's address.

Each step needs an admin group with `ACT_REKEY` and `PRIV_GROUP` at its full threshold. Step 2 needs S2's own signers. The finding is rated Medium because those signers have just approved the second upgrade, so they should still be available when the freeze is noticed. If S2's signers can no longer reach the threshold, treat the impact as High: we found no other recovery path.

**Recommendation**:
1. Have `fetchSafeCloneConfig` add the source safe's own address to `rekeyedAddresses`. A second PoC confirmed that this alone makes the next upgrade carry it. This needs no contract change.
2. Before proposing a migration, look up accounts whose auth address is the safe (an indexer query) and warn about any that are not registered.
3. Account for the 15-address limit in `buildMigrationRekeyPayload`. Batches must move external addresses first and the safe itself last, or the remainder is stranded.
4. Document the recovery procedure, and add a two-upgrade e2e test.

---

### [L-01] The Rekeyed-Address Registry Form Fails on Every Safe Since v2.0.0

**Severity**: Low (fails loudly, but blocks the workaround for [M-01])
**Status**: Fixed ([#23](https://github.com/ludovit-scholtz/algo-safe/pull/23))
**File**: `projects/algo-safe-frontend/src/services/algoSafeMigration.ts:43-60, 108-117`

**Description**: `toAdminChangeTuple` builds 14 fields. `AdminChange` has had 15 since v2.0.0 added `guardAmount`. A cast to `any` hides the mismatch from the compiler. `SignerGroupManagementPage.tsx` has its own copy of this function, which does include the field.

**Evidence**: calling `proposeRekeyedAddressChange` against a v3.4.0 safe throws `Cannot encode value as uint64: undefined`. Adding and removing entries share this code. Only v3.4.0 was tested; v2.0.0 to v3.3.0 are included because they use the same 15-field struct.

**Impact**: operators cannot maintain the registry from the UI, so upgrades miss addresses that should move. `upgrade.spec.ts` does not catch this: it never exercises registry changes, although `CLAUDE.md` describes it as the e2e test for that page.

**Recommendation**: use one shared tuple helper that includes `guardAmount`, choose the 14- or 15-field shape by detected version, and add registry add/remove to `upgrade.spec.ts`.

---

### [L-02] Reactivating a Group Revives Its Old Approved Proposals

**Severity**: Low
**Status**: Fixed in v3.6.0 and v3.6.1 ([#27](https://github.com/ludovit-scholtz/algo-safe/pull/27), [#29](https://github.com/ludovit-scholtz/algo-safe/pull/29))
**File**: `contract.algo.ts:1376-1391` (`ADM_SET_ACTIVE`), `:745-765` (`cancelProposal`)

**Description**: `CLAUDE.md` recommends deactivating a group to neutralise an unwanted proposal that is ready to execute. Deactivation blocks execution but does not change `membershipEpoch`, so the approvals remain valid. Other members cannot cancel the proposal, because it is not stale. Once the group is reactivated, anyone can execute it until it expires, which can be up to 20,000,000 rounds after creation.

**Evidence**: PoC passes. A ready payment in a deactivated group executed after reactivation, with no new approval.

**Impact**: an operator who suspends a group during an incident and later restores it may release the payment they meant to stop.

**Recommendation**: increment `membershipEpoch` when a group goes from active to inactive. This invalidates pending proposals and also lets any member cancel them. Until then, remove the compromised member before reactivating, which has the same effect. If that would leave fewer members than the threshold, add a replacement first, or keep the group disabled until the proposals expire.

---

### [L-03] The x402 Client Is Tied to the Oldest Contract Version and Overpays Fees

**Severity**: Low (demo client)
**Status**: Fixed ([#28](https://github.com/ludovit-scholtz/algo-safe/pull/28))
**File**: `projects/algo-safe-x402-client/src/algo-safe-scheme.ts:15, 19, 70, 149, 182-206`

- **Legacy only.** Payments use `proposeAssetTransfer`, which exists in just one registered client, `ebd1cf10…` (added 2026-06-08). That version predates every audit remediation. A safe on v3.4.0 is rejected with an explicit error, so users must choose between x402 payments and a patched contract.
- **Fees.** `MIN_APP_CALL_FEE` is 200,000 µALGO, not the 1,000 µALGO minimum. It is applied to both calls, so each payment costs the signer 0.4 ALGO, far more than the shop's $0.001 example price.
- **Default safe.** If `config.safe` is omitted, the client silently uses a hard-coded app ID and group. The bundled `index.ts` relies on this.

This commit did fix a real problem here: the seller's response can no longer choose the safe, group or proposal. That change is correct.

**Recommendation**: build payments with `createAssetSafeTxn` and `proposeTransactionGroup` (`execute: true` for threshold-1 groups), derive fees from simulation as the frontend does, and make `safe` a required setting.

---

### [L-04] Upgrading Drops Custodian Guards and Can Renumber Groups

**Severity**: Low
**Status**: Partly fixed: the upgrade page now lists both gaps ([#31](https://github.com/ludovit-scholtz/algo-safe/pull/31)); guards are still set by hand
**File**: `projects/algo-safe-contracts/src/migration.ts:145-226, 281-302`

**Description**: the clone includes custodian groups but not their asset guards. It also skips inactive and dissolved groups, so later groups get new IDs.

**Evidence**: PoC passes. A safe with one guard produced a clone with none, and custodian group 3 became group 2.

**Impact**: the guard gap is safe but disruptive. A custodian protocol cannot move any funds until an admin recreates each guard. Renumbering is riskier for integrations: an agent or protocol configured with a group ID may address the wrong group. Membership checks prevent unauthorised use.

**Recommendation**: have `fetchSafeCloneConfig` return guards and the old-to-new ID mapping. Show both in the upgrade UI and offer to propose the guards. Document both effects.

---

### [I-01] Hard-Coded Protocol Limits Are Now Out of Date

**Severity**: Informational (R-26)
**File**: `contract.algo.ts:110-116`; `CLAUDE.md`; `scripts/check-program-size.ts`

MainNet, TestNet and LocalNet all run consensus v43. The contract's limits are stricter than the protocol, so this is safe but restrictive.

| Limit | Contract / docs | Protocol now |
|---|---|---|
| Accounts per app call | 4 | 8 |
| Total app argument bytes | 2,048 | 16,384, with a surcharge above 2,048 |
| Extra program pages | 3 (8,192 bytes in total) | 7 (16,384 bytes in total), with a surcharge |

Transaction access lists (up to 16 entries) are also unsupported. Update the documentation, and revisit the limits in the next contract release. The 7,800-byte gate is still a sensible budget, but 8,192 bytes is no longer a hard ceiling.

---

### [I-02] Dependency Advisories and Stale Lockfiles

**Severity**: Informational (R-28)

- One high advisory: `decode-uri-component` (denial of service), reaching the frontend through `@blockshake/defly-connect` and WalletConnect v1. It does not affect keys or signing.
- `elliptic` (low) also reaches the frontend, through the Node polyfills. The other advisories shown for the contracts package sit under build, lint and test tooling.
- The standalone lockfiles in the x402 projects do not all match their manifests. The client, facilitator and shop `pnpm-lock.yaml` files and the facilitator's `package-lock.json` still resolve `@x402/avm` 2.14.0, while the manifests require `^2.35.0`. The two versions use incompatible network IDs, as the shop README explains. The workspace root lockfile should be the only one, or the others should be regenerated.

---

### [I-03] Documentation Drift

**Severity**: Informational (R-33)

- `PRODUCT-DESCRIPTION.md`, "Safe Upgrade", step 3: "the new contract controls every address" is wrong for unregistered addresses ([M-01]).
- `PRODUCT-DESCRIPTION.md:719` says `execute: true` works only for 1-of-1 groups. It works for any group with threshold 1.
- `projects/algo-safe-contracts/README.md:401` still refers to the removed `isRekeyedAddress` and `getRekeyedAddress` getters.
- `CLAUDE.md` overstates what `upgrade.spec.ts` covers ([L-01]).
- `CLAUDE.md:109` and `PRODUCT-DESCRIPTION.md:110` say a close-out cannot bypass a spending limit. [H-01] disproves this.

---

### [I-04] Pera Discover Detection Is a Loose Match

**Severity**: Informational
**File**: `projects/algo-safe-frontend/src/lib/peraDiscover.ts:75`

Auto-connect runs when the user agent contains `pera`. Legacy Opera user agents contain "Opera", which also matches. The effect is an unexpected wallet prompt on a first visit; nothing is signed. Match a more specific token if Pera provides one.

---

### Verified as Sound

| Area | Result |
|---|---|
| v3.4.0 remediations | Expiry cap, immediate pruning of cancelled proposals, dissolved-group cancellation and the `groupType` bound are all present in committed code, and their tests pass. |
| Proposal lifecycle | `EXECUTED` is reachable only from `READY`. `CANCELLED` is reachable only from `ACTIVE` or `READY`. |
| Execution-time checks | Threshold, epoch, active flag, pause, cooldown and privileges are all read live. |
| Payload binding | Appends are proposer-only and blocked after an independent approval. Approvals name the payload version. |
| Inner-transaction fees | Every `itxn_field Fee` in the TEAL is 0 on the paths the contract uses, including the budget helper. An outside caller cannot drain the safe through fees. |
| Box keys | No collisions between prefixes or payload slots. |
| Custodian guards | [H-01] does not apply: all inflows a custodian can create are themselves charged to a guard. |
| Codecs and constants | All six codecs and all shared constants match the contract. |
| Asset-destroy label (R-52) | `algoSafeProposals.ts:346-353` labels an existing asset with four empty roles as a destroy. Checked by reading; no automated test covers it. |
| Reentrancy | Prevented by the AVM. |

---

## 5. Missing Test Scenarios

### Missing Test: App-Call Inflow Followed by a Close-Out ([H-01])
**Description**: a tracked close-out cannot sweep funds that an earlier app call in the same proposal brought in.
**Risk if Untested**: spending limits can be bypassed without any test failing.
**Test Steps**:
1. Create a group with `ACT_APPL | ACT_AXFER` and a daily limit of 50, and a vault app holding 1,000 units.
2. Execute a proposal with the vault withdrawal followed by a close-out transfer.
3. Check the balances of the safe and the recipient, and `dailyUsage`.

**Expected Behavior**: execution reverts and nothing moves.
**Edge Cases to Include**: close-out placed before the app call (must still work); close-out of an untracked asset; the app call and the close-out in different payload chunks.
**Priority**: High

### Missing Test: ALGO Close-Out from a Rekeyed Address After an Inflow ([H-01])
**Description**: the same rule holds for ALGO and for a sender other than the safe.
**Risk if Untested**: a fix that covers only assets would leave the ALGO path open.
**Test Steps**:
1. Rekey an external account to the safe and set an ALGO daily limit.
2. Execute a proposal in which an app call pays that account, followed by a payment from it with a close address.
3. Check the balances and `dailyUsage`.

**Expected Behavior**: execution reverts.
**Edge Cases to Include**: inflow to the safe but close-out from the rekeyed account; a rekeyed account that holds only its minimum balance.
**Priority**: High

### Missing Test: Two Consecutive Upgrades ([M-01])
**Description**: control of every address survives a chain of upgrades.
**Risk if Untested**: the treasury can be frozen by the documented upgrade procedure.
**Test Steps**:
1. Fund safe S1, upgrade it to S2, and pay from S1's address through S2.
2. Upgrade S2 to S3 with the unmodified library helpers.
3. Pay from S1's address through S3.

**Expected Behavior**: the payment succeeds, and S1's address answers to S3.
**Edge Cases to Include**: a registered external address; a rekeyed address missing from the registry (must warn); more than 15 external addresses.
**Priority**: High

### Other Missing Tests

| Scenario | Expected behaviour | Priority |
|---|---|---|
| Registry add and remove through the frontend service ([L-01]) | A proposal is created on v1.x and v3.x safes | Medium |
| Deactivate, then reactivate a group with a ready proposal ([L-02]) | The old proposal cannot execute | Medium |
| Clone of a safe with guards and an inactive group ([L-04]) | Guards and the ID mapping are reported | Low |
| Preview of an asset-config payload with all four roles empty (R-52) | Shown as "Destroy asset" | Low |

**Carried over**: expiry at the exact boundary round; limit rollover at the exact period boundary; maximum-size payload executed end to end; box creation with insufficient funding (R-24); adversarial ARC-4 bytes (R-16).

---

## 6. Documentation Gaps

### Documentation Gap: Where Funds Live After an Upgrade
**Missing Information**: funds remain at the first safe's address, which must be registered in every successor. The recovery procedure is also undocumented.
**User Impact**: operators can freeze their treasury by following the current guide.
**Recommended Documentation**:
- An upgrade moves control, not funds.
- Register every earlier safe address before the next upgrade, and check for unregistered rekeyed accounts.
- The recovery steps from [M-01].

**Location**: `PRODUCT-DESCRIPTION.md`, "Safe Upgrade"; contracts `README.md`, "Rekeyed-address registry & safe migration".
**Priority**: High

### Documentation Gap: What Spending Limits Do Not Cover
**Missing Information**: a limit tracks one asset. Other assets are unlimited, and value moved by app calls is not counted.
**User Impact**: operators may treat a limit as a cap on everything an agent can do.
**Recommended Documentation**:
- Which transfers a limit counts, and which it does not.
- Why app-call rights and transfer rights should sit in separate groups.

**Location**: `PRODUCT-DESCRIPTION.md`, spending-limit section.
**Priority**: High

---

## 7. Security Best Practices

| Practice | Status |
|---|---|
| Privileges re-checked at execution | ✅ |
| Input bounds on stored values | ✅ |
| Bounded proposal lifetime and reclaimable storage | ✅ (approval boxes are still never deleted, R-43) |
| Immutable, hash-pinned validator | ✅ |
| Reproducible build | ✅ |
| Spending limits cannot be bypassed | ❌ [H-01] |
| Upgrades carry over all controlled addresses | ❌ [M-01] |
| Emergency deactivation is durable | ⚠️ [L-02] |
| Clean dependency audit | ⚠️ [I-02] |

---

## 8. Risk Assessment

The approval core remains sound: no path was found to execute without the required approvals, to execute twice, or to lock out governance. The material risks are now in two places. One is spending limits on groups that can also call apps. The other is repeated upgrades, a path that had not been tested before.

[`RISK-REGISTRY.md`](./RISK-REGISTRY.md) holds the full risk model. This audit adds **R-55** to **R-60**, reopens **R-09**, and re-scores **R-18**, **R-20** and **R-26**. The other open and partially mitigated entries keep their scores. Entries about operations, regulation or industry-wide risk were re-read, not re-investigated.

---

## 9. Recommendations (Prioritised)

1. **Now, no contract change**: fix the clone configuration ([M-01]) and the registry form ([L-01]), then publish the package and the frontend together.
2. **Now, operators**: separate app-call rights from transfer rights on any group that depends on a spending limit.
3. **Next contract release (v3.5.0)**: reject a tracked close-out after an app call ([H-01]), and bump the epoch on deactivation ([L-02]). Consider raising the account limit to 8 ([I-01]).
4. **Before promoting x402 use**: move the client to the current contract interface ([L-03]).
5. **Then**: carry guards across upgrades ([L-04]), clean up lockfiles and advisories ([I-02]), and correct the documentation ([I-03]).

---

## 10. Testing Recommendations

- Turn the PoCs for [H-01], [M-01], [L-02] and [L-04] into permanent regression tests alongside each fix.
- For accounting tests, assert real balances and recorded usage, not just that a call reverted.
- Test upgrades as a chain of at least two hops.
- Remove `any` casts around `AdminChange` where possible. One of them hid [L-01].

---

## 11. Compliance and Standards

- **ARC-4**: on-chain usage conforms. The frontend registry call does not match the current method signature ([L-01]).
- **ARC-28**: events are emitted for every state change.
- **ARC-56**: display aid only; registry trust limits are unchanged (R-47).
- **AVM limits**: within all current limits, and stricter than the protocol in places ([I-01]).

---

## 12. Appendix

### A. PoC Results

| PoC | What was asserted | Result |
|---|---|---|
| A ([H-01]) | Control reverts with `daily limit exceeded`; attack delivers 1,000 units with `dailyUsage` 0 | Pass |
| B ([M-01]) | Works after the first upgrade; three `unauthorized` failures after the second; three recovery steps succeed | Pass |
| B2 ([M-01] fix) | With S1 registered, S1's address answers to S3 after the second upgrade | Pass |
| C ([L-04]) | Guards 1 → 0; the custodian group becomes group 2 | Pass |
| D ([L-02]) | Proposal status is `EXECUTED` after reactivation | Pass |
| Registry ([L-01]) | Frontend service call against a v3.4.0 safe | Throws, as reported |

PoC A failed on its first run because the client library ran out of resource references for a single app call. An extra no-op app call in the outer group supplied them. An attacker can do the same.

### B. Verification Notes and Limitations

- The rekeyed-address ALGO variant of [H-01] follows from the same code but was not executed.
- In PoC D, only the final execution was asserted. That other members cannot cancel the proposal comes from reading the code.
- The x402 findings come from reading the code; no live payment was made.
- Consensus parameters come from go-algorand `master`, matched to the version string reported by each network.
- PoC files were removed after use. Only the two files under `audits/` changed.
