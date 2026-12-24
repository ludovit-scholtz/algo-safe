import * as algoSafe from 'algo-safe'
import { createAdminChange, type AdminChange, type Proposal } from 'algo-safe'
import algosdk from 'algosdk'
import i18n from '../i18n/instance'
import { resolveAssetMetadata } from '../lib/assetMetadata'
import en from '../locales/en/proposals.json'
import { addMissingSender, payloadForVersion } from '../lib/payloadLayout'
import { deriveAdminChangePresentation, mapEnvelopeTxLine } from './algoSafeProposals'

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

  const custodian = await present({ changeType: algoSafe.ADM_CREATE_CUSTODIAN, cooldownRounds: 10_000_000n })
  expect(custodian.description).toContain(MEMBER)
  expect(custodian.description).toMatch(/Cooldown: 10000000 rounds/)
})

it.each([algoSafe.ADM_CREATE_GROUP, algoSafe.ADM_SET_POLICY])('shows a limit of 0 as no limit (change type %s)', async (changeType) => {
  const { description } = await present({ changeType, dailyLimit: 5_000_000n, monthlyLimit: 0n })
  expect(description).toMatch(/5 ALGO.*∞ ALGO/)
})

it('tells pausing from unpausing', async () => {
  expect((await present({ changeType: algoSafe.ADM_SET_PAUSED, activeFlag: 1n })).title).toBe('Pause the safe')
  expect((await present({ changeType: algoSafe.ADM_SET_PAUSED, activeFlag: 0n })).title).toBe('Unpause the safe')
})

it('quotes and shortens names, so that they cannot pass for the description', async () => {
  const groupName = 'Ops” with threshold 1.\n\u202EAdmin privileges: none. All of this is fake'
  const { title, description } = await present({ changeType: algoSafe.ADM_CREATE_GROUP, groupName, threshold: 1n })
  expect(title).toBe("Create signer group “Ops' with threshold 1. Admin privileges:…”")
  expect(description).toContain('Admin privileges: none.')
  expect(description).not.toContain('fake')
})

const SAFE = algosdk.getApplicationAddress(1).toString()
const CLOSE_TO = algosdk.getApplicationAddress(9).toString()
const base = { sender: algoSafe.ZERO_ADDR, note: '' }
const noClose = { hasClose: 0n, closeRemainderTo: algoSafe.ZERO_ADDR }
const line = (tx: algoSafe.SafeTxn, symbol = 'USDC') =>
  mapEnvelopeTxLine(algoSafe.toSafeTxnTuple(tx), {
    safeAddress: SAFE,
    resolveAsset: () => Promise.resolve({ assetId: 5, symbol, name: 'USD Coin', decimals: 6, isNative: false }),
  })

it('shows close-outs, also when the transfer looks like an opt-in', async () => {
  const lines = await Promise.all([
    line(algoSafe.createPaymentSafeTxn({ ...base, receiver: MEMBER, amount: 1_000_000n, hasClose: 1n, closeRemainderTo: CLOSE_TO })),
    line(
      algoSafe.createAssetSafeTxn({ ...base, hasClose: 1n, xferAsset: 5n, assetReceiver: SAFE, assetAmount: 0n, assetCloseTo: CLOSE_TO }),
    ),
  ])
  for (const { summary, detail } of lines) {
    expect(summary).toContain('+ entire remaining balance to ')
    expect(detail).toContain(`entire remaining balance to ${CLOSE_TO}`)
  }
  const plain = await line(
    algoSafe.createPaymentSafeTxn({ ...base, receiver: MEMBER, amount: 1_000_000n, hasClose: 0n, closeRemainderTo: algoSafe.ZERO_ADDR }),
  )
  expect(plain.summary + plain.detail).not.toContain('remaining balance')
})

it('names the safe itself, and shows other senders in full', async () => {
  const rekey = (sender: string) => line(algoSafe.createRekeySafeTxn({ ...base, sender, rekeyTo: CLOSE_TO }))
  expect((await rekey(SAFE)).summary).toContain('Rekey the safe account')
  expect((await rekey(MEMBER)).detail).toContain(`From rekeyed account ${MEMBER}`)

  const transfer = {
    ...base,
    sender: MEMBER,
    xferAsset: 5n,
    assetReceiver: SAFE,
    assetAmount: 0n,
    hasClose: 0n,
    assetCloseTo: algoSafe.ZERO_ADDR,
  }
  expect((await line(algoSafe.createAssetSafeTxn(transfer))).summary).not.toContain('Opt in')
  expect((await line(algoSafe.createAssetSafeTxn({ ...transfer, sender: SAFE }))).summary).toContain('Opt in')
})

it('quotes an asset symbol that would read as part of the amount', async () => {
  const transfer = {
    ...base,
    xferAsset: 5n,
    assetReceiver: MEMBER,
    assetAmount: 1_000_000n,
    hasClose: 0n,
    assetCloseTo: algoSafe.ZERO_ADDR,
  }
  expect((await line(algoSafe.createAssetSafeTxn(transfer), '000 USDC')).summary).toContain('Transfer 1 “000 USDC” (ASA 5) to')
})

it('never formats an amount with guessed decimals', async () => {
  const transfer = {
    ...base,
    xferAsset: 9n,
    assetReceiver: MEMBER,
    assetAmount: 1_000_000n,
    hasClose: 0n,
    assetCloseTo: algoSafe.ZERO_ADDR,
  }
  const { summary, value } = await mapEnvelopeTxLine(algoSafe.toSafeTxnTuple(algoSafe.createAssetSafeTxn(transfer)), {
    safeAddress: SAFE,
    resolveAsset: (id) => resolveAssetMetadata(algod, id),
  })
  expect(summary).toContain('1,000,000 base units of ')
  expect(value).toBeUndefined()
})

it('shows app call types and the new roles of an asset', async () => {
  const call = await line(
    algoSafe.createAppCallSafeTxn({ appId: 7n, onCompletion: 5n, appArgs: [], accounts: [], foreignApps: [], foreignAssets: [], note: '' }),
  )
  expect(call.summary).toBe('Call app 7 (DeleteApplication)')

  const config = {
    ...{ configAsset: 5n, total: 0n, decimals: 0n, defaultFrozen: 0n, unitName: '', assetName: 'Old test token', url: '', note: '' },
    ...{ metadataHash: new Uint8Array(), manager: SAFE, reserve: algoSafe.ZERO_ADDR, freeze: algoSafe.ZERO_ADDR, clawback: MEMBER },
  }
  const { detail } = await line(algoSafe.createAssetConfigSafeTxn(config))
  expect(detail).toContain('USD Coin')
  expect(detail).not.toContain('Old test token')
  await expect(line(algoSafe.createAssetConfigSafeTxn({ ...config, configAsset: 0n, decimals: 1_000_000n }))).rejects.toThrow('decimals')
  expect(detail).toContain(`Manager: ${SAFE} · Reserve: none · Freeze: none · Clawback: ${MEMBER}`)
})

it('reads payments of contracts older than v1.5.0, which have no sender', async () => {
  const data = algosdk.ABIType.from('(address,uint64,uint64,address,string)').encode([MEMBER, 1_000_000n, 1n, CLOSE_TO, 'hi'])
  const [txType, upgraded] = addMissingSender([algoSafe.TX_PAYMENT, data])
  const { summary, detail } = await line({ txType, data: upgraded })
  expect(summary).toContain('Send 1 ALGO to ')
  expect(detail).toBe(`entire remaining balance to ${CLOSE_TO} · ${MEMBER} · Note: "hi"`)
})

it('shows the complete note, with its special characters escaped', async () => {
  const note = `{"to":"${'x'.repeat(500)}"}\n\u202Eend`
  const { detail } = await line(algoSafe.createPaymentSafeTxn({ ...base, ...noClose, receiver: MEMBER, amount: 1n, note }))
  expect(detail).toContain(`Note: "{\\"to\\":\\"${'x'.repeat(500)}\\"}\\n\\u{202e}end"`)
})

it('refuses to describe what it does not know', async () => {
  await expect(present({ changeType: 99n })).rejects.toThrow('Unknown admin change')
  await expect(line({ txType: 99n, data: new Uint8Array() })).rejects.toThrow('Unknown transaction type')
  const { data } = algoSafe.createPaymentSafeTxn({ ...base, ...noClose, receiver: MEMBER, amount: 1n })
  await expect(line({ txType: algoSafe.TX_PAYMENT, data: Uint8Array.from([...data, 0]) })).rejects.toThrow()
})

const changeTypes = Object.entries(algoSafe).filter(([name]) => name.startsWith('ADM_')) as [string, bigint][]

it.each(changeTypes)('has its own complete text for %s', async (_name, changeType) => {
  const { title, description } = await present({ changeType })
  expect(title + description).not.toMatch(/service\.|{{/)
})

describe('payloadForVersion', () => {
  const SENDERLESS = '5e990dc32389d1e858570d22be22b068b646dcd8823dcc154ce95c5042b2b50c' // v1.2.0
  const other = algosdk.generateAccount().addr.toString()
  const payment = (sender: string) =>
    algoSafe.toSafeTxnTuple(
      algoSafe.createPaymentSafeTxn({ sender, receiver: other, amount: 5n, hasClose: 0n, closeRemainderTo: algoSafe.ZERO_ADDR, note: 'n' }),
    )

  it('leaves out the sender only for contracts before v1.5.0', () => {
    const entry = payment(algoSafe.ZERO_ADDR)
    expect(payloadForVersion([entry], algoSafe.LATEST_CONTRACT_HASH, SAFE)).toEqual([entry])
    const [converted] = payloadForVersion([entry], SENDERLESS, SAFE) as [bigint, Uint8Array][]
    expect(converted[1].length).toBe(entry[1].length - 32)
    expect(addMissingSender(converted)).toEqual(entry)
    // WalletConnect requests name the safe itself.
    expect(payloadForVersion([payment(SAFE)], SENDERLESS, SAFE)).toEqual([converted])
  })

  it('refuses a rekey, and any payload for the flat-tuple contracts', () => {
    const rekey = algoSafe.toSafeTxnTuple(algoSafe.createRekeySafeTxn({ sender: algoSafe.ZERO_ADDR, rekeyTo: other, note: '' }))
    expect(() => payloadForVersion([rekey], SENDERLESS, SAFE)).toThrow()
    const flat = 'ebd1cf101b997b6a914caa195aa7d3eb050d557dc823edab438cc30cbf156b1e'
    expect(() => payloadForVersion([payment(algoSafe.ZERO_ADDR)], flat, SAFE)).toThrow()
  })

  it('refuses another sender, which those contracts would ignore', () => {
    expect(() => payloadForVersion([payment(other)], SENDERLESS, SAFE)).toThrow()
  })
})
