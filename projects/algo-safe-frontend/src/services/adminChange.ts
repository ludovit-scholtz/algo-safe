import { createAdminChange, type AdminChange } from 'algo-safe'

export type AdminChangeArgs = { groupId: bigint; change: AdminChange; expiryRound: bigint; ensureBudgetValue: bigint }

/**
 * Arguments for `proposeAdminChange` on any deployed contract version.
 *
 * Pass named arguments and a struct object, never a positional tuple: the typed
 * client encodes the struct from its own app spec, so the field list and the
 * argument count always match the deployed version (`AdminChange` has 14 fields
 * before v2.0.0 and 15 since, and the earliest contracts have no
 * `ensureBudgetValue`). A hand-written tuple silently went stale when
 * `guardAmount` was added (2026-12-23 audit, L-01).
 */
export function adminChangeArgs(groupId: bigint, change: Partial<AdminChange>, expiryRound: bigint): AdminChangeArgs {
  return {
    groupId,
    change: createAdminChange(change),
    expiryRound,
    ensureBudgetValue: 0n,
  }
}
