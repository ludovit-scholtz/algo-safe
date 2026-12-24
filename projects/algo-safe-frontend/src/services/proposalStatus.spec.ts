import { mapStatus, STATUS_ACTIVE, STATUS_CANCELLED, STATUS_EXECUTED, STATUS_READY } from './proposalStatus'

const proposal = (status: bigint, epochAtCreation?: bigint) => ({ status, expiryRound: 100n, epochAtCreation })

describe('mapStatus', () => {
  it('reports open proposals by their approval state', () => {
    expect(mapStatus(proposal(STATUS_ACTIVE, 0n), 100n, 0n)).toBe('pending')
    expect(mapStatus(proposal(STATUS_READY, 0n), 100n, 0n)).toBe('ready')
  })

  it('reports open proposals as invalidated once the group epoch moved on or the group is gone', () => {
    expect(mapStatus(proposal(STATUS_READY, 0n), 50n, 1n)).toBe('invalidated')
    expect(mapStatus(proposal(STATUS_ACTIVE, 0n), 50n, undefined)).toBe('invalidated')
  })

  it('keeps the older statuses ahead of the epoch check', () => {
    expect(mapStatus(proposal(STATUS_EXECUTED, 0n), 200n, 1n)).toBe('executed')
    expect(mapStatus(proposal(STATUS_CANCELLED, 0n), 200n, 1n)).toBe('cancelled')
    expect(mapStatus(proposal(STATUS_READY, 0n), 101n, 1n)).toBe('expired')
  })

  it('ignores epochs on contracts that have none', () => {
    expect(mapStatus(proposal(STATUS_READY), 50n, undefined)).toBe('ready')
  })
})
