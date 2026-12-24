import type { ProposalStatus } from './types'

export const STATUS_ACTIVE = 1n
export const STATUS_READY = 2n
export const STATUS_EXECUTED = 3n
export const STATUS_CANCELLED = 4n

/**
 * Status shown for a proposal. `groupEpoch` is the live `membershipEpoch` of its group, or undefined
 * when the group no longer exists. An open proposal whose epoch no longer matches can never be
 * approved or executed, only cancelled: a member was removed, or the group was deactivated.
 */
export function mapStatus(
  proposal: { status: bigint; expiryRound: bigint; epochAtCreation?: bigint },
  currentRound: bigint,
  groupEpoch: bigint | undefined,
): ProposalStatus {
  if (proposal.status === STATUS_EXECUTED) return 'executed'
  if (proposal.status === STATUS_CANCELLED) return 'cancelled'
  if (currentRound > proposal.expiryRound) return 'expired'
  // Contracts from before epochs existed have none to compare.
  if (proposal.epochAtCreation !== undefined && proposal.epochAtCreation !== groupEpoch) return 'invalidated'
  return proposal.status === STATUS_READY ? 'ready' : 'pending'
}

/** Translation key for a failed approval or execution. Both are refused when the contents changed after the page loaded. */
export const reviewErrorKey = (error: unknown, fallback: 'approveFailed' | 'executionFailed') =>
  `detail.toasts.${String(error).includes('payload changed since review') ? 'payloadChanged' : fallback}` as const
