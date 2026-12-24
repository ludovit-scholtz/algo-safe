import * as algoSafe from 'algo-safe'
import { createAdminChange, type AdminChange, type Proposal } from 'algo-safe'
import algosdk from 'algosdk'
import i18n from '../i18n/instance'
import en from '../locales/en/proposals.json'
import { deriveAdminChangePresentation } from './algoSafeProposals'

const MEMBER = algosdk.getApplicationAddress(2).toString()

/** Algod that knows only asset 5 (6 decimals). */
const algod = {
  getAssetByID: (id: bigint) => ({
    do: () => (id === 5n ? Promise.resolve({ params: { unitName: 'USDC', decimals: 6 } }) : Promise.reject(new Error('not found'))),
  }),
} as unknown as algosdk.Algodv2

const present = (change: Partial<AdminChange>) =>
  deriveAdminChangePresentation(
    createAdminChange({ targetGroupId: 3n, memberAddr: MEMBER, ...change }),
    { groupId: 1n, proposer: MEMBER } as Proposal,
    () => Promise.resolve({ assetId: 0, symbol: 'ALGO', name: 'Algo', decimals: 6, isNative: true }),
    algod,
  )

beforeAll(() => i18n.init({ lng: 'en', resources: { en: { proposals: en } }, interpolation: { escapeValue: false } }))

it('shows the custodian, asset and whole-token amount of a guard', async () => {
  const usdc = await present({ changeType: algoSafe.ADM_SET_GUARD, limitAssetId: 5n, guardAmount: 1_000_500_000n })
  expect(usdc.title).toBe('Set custodian group #3 guard to 1,000.5 USDC (ASA 5)')
  expect(usdc.description).toContain('custodian group #3 to spend 1,000.5 USDC (ASA 5) in total')

  const algo = await present({ changeType: algoSafe.ADM_SET_GUARD, guardAmount: 2_000_000n })
  expect(algo.description).toContain('spend 2 ALGO in total')

  const removed = await present({ changeType: algoSafe.ADM_REMOVE_GUARD, limitAssetId: 5n })
  expect(removed.title).toBe('Remove USDC (ASA 5) guard from custodian group #3')
})

it('shows base units when the asset cannot be read', async () => {
  const { description } = await present({ changeType: algoSafe.ADM_SET_GUARD, limitAssetId: 9n, guardAmount: 1_000_000n })
  expect(description).toContain('1,000,000 base units of ASA 9 (decimals could not be read)')
})

it('shows the full member address and the admin privileges of a new group', async () => {
  const group = await present({ changeType: algoSafe.ADM_CREATE_GROUP, adminPrivileges: algoSafe.PRIV_GROUP })
  expect(group.description).toContain(MEMBER)
  expect(group.description).toContain('Admin privileges: group administration.')

  const custodian = await present({ changeType: algoSafe.ADM_CREATE_CUSTODIAN })
  expect(custodian.description).toContain(MEMBER)
})

it.each([algoSafe.ADM_CREATE_GROUP, algoSafe.ADM_SET_POLICY])('shows a limit of 0 as no limit (change type %s)', async (changeType) => {
  const { description } = await present({ changeType, dailyLimit: 5_000_000n, monthlyLimit: 0n })
  expect(description).toMatch(/5 ALGO.*∞ ALGO/)
})

it('tells pausing from unpausing', async () => {
  expect((await present({ changeType: algoSafe.ADM_SET_PAUSED, activeFlag: 1n })).title).toBe('Pause the safe')
  expect((await present({ changeType: algoSafe.ADM_SET_PAUSED, activeFlag: 0n })).title).toBe('Unpause the safe')
})

const changeTypes = Object.entries(algoSafe).filter(([name]) => name.startsWith('ADM_')) as [string, bigint][]

it.each(changeTypes)('has its own complete text for %s', async (_name, changeType) => {
  const { title, description } = await present({ changeType })
  expect(title).not.toBe(en.service.admin.fallbackTitle)
  expect(title + description).not.toMatch(/service\.|{{/)
})
