import { readdirSync } from 'node:fs'
import { AlgorandClient, algo, microAlgo } from '@algorandfoundation/algokit-utils'
import { expect, test } from '@playwright/test'
import {
  ADM_ADD_MEMBER,
  ADM_CHANGE_THRESHOLD,
  createAssetSafeTxn,
  createPaymentSafeTxn,
  deployValidator,
  getClient,
  hasModernAbi,
  LATEST_CONTRACT_HASH,
  toSafeTxnGroup,
} from 'algo-safe'
import algosdk from 'algosdk'
import {
  approveLiveProposal,
  cancelLiveProposal,
  executeLiveProposal,
  fetchLiveProposal,
  fetchLiveProposals,
  proposeLiveTransactionGroup,
} from '../src/services/algoSafeProposals'
import type { Safe } from '../src/services/types'

// Runs the proposal service against every contract version on AlgoKit LocalNet.

const TOKEN = 'a'.repeat(64)
const algodClient = new algosdk.Algodv2(TOKEN, 'http://localhost', 4001)
const algorand = AlgorandClient.fromConfig({
  algodConfig: { server: 'http://localhost', port: 4001, token: TOKEN },
  kmdConfig: { server: 'http://localhost', port: 4002, token: TOKEN },
})
// The package keeps one generated client per released contract.
const CONTRACT_HASHES = readdirSync('../algo-safe-contracts/clients').filter((name) => /^[0-9a-f]{64}$/.test(name))
const FLAT_TUPLE_VERSIONS = ['ebd1cf10', '1a77ba21', 'f555578c']

const ZERO_ADDRESS = algosdk.ALGORAND_ZERO_ADDRESS_STRING
const payment = (receiver: string, amount: bigint) =>
  toSafeTxnGroup([createPaymentSafeTxn({ sender: ZERO_ADDRESS, receiver, amount, hasClose: 0n, closeRemainderTo: ZERO_ADDRESS, note: 'hi' })])
const transfer = (xferAsset: bigint, assetReceiver: string, assetAmount: bigint) =>
  toSafeTxnGroup([
    createAssetSafeTxn({ sender: ZERO_ADDRESS, xferAsset, assetReceiver, assetAmount, hasClose: 0n, assetCloseTo: ZERO_ADDRESS, note: '' }),
  ])

async function newAccount() {
  const account = algosdk.generateAccount()
  const dispenser = await algorand.account.localNetDispenser()
  await algorand.send.payment({ sender: dispenser.addr, receiver: account.addr, amount: algo(20), suppressLog: true })
  algorand.setSignerFromAccount(account)
  return account
}

async function deploySafe(hash: string) {
  const owner = await newAccount()
  const args: unknown[] = ['Test safe']
  if (hasModernAbi(hash)) args.push(await deployValidator({ algodClient, sender: owner.addr.toString(), signer: algosdk.makeBasicAccountTransactionSigner(owner) }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Client = getClient(hash) as any
  // Each generated client carries the spec, and with it the TEAL source, of its own version.
  const spec = new Client({ algorand, appId: 1n, defaultSender: owner.addr }).appClient.appSpec
  const factory = algorand.client.getAppFactory({ appSpec: spec, defaultSender: owner.addr })
  const { result } = await factory.send.create({ method: 'createApplication', args: args as never, suppressLog: true })
  const client = new Client({ algorand, appId: result.appId, defaultSender: owner.addr })
  await algorand.send.payment({ sender: owner.addr, receiver: result.appAddress, amount: algo(5), suppressLog: true })
  await client.send.bootstrap({ args: ['Admins'], populateAppCallResources: true, suppressLog: true })
  const context = {
    algodClient,
    safe: { appId: Number(result.appId), address: result.appAddress.toString() } as unknown as Safe,
    activeAddress: owner.addr.toString(),
    transactionSigner: algosdk.makeBasicAccountTransactionSigner(owner),
  }
  return { owner, client, context }
}

type Deployed = Awaited<ReturnType<typeof deploySafe>>

/** Adds a second member and raises the threshold to 2, so that the proposer's own approval is not enough. */
async function addSecondSigner({ client, context }: Deployed) {
  const second = await newAccount()
  const none = {
    ...{ targetGroupId: 1n, groupName: '', memberAddr: ZERO_ADDRESS, memberType: 1n, memberLabel: '', threshold: 0n },
    ...{ adminPrivileges: 0n, allowedActions: 0n, limitAssetId: 0n, dailyLimit: 0n, monthlyLimit: 0n, cooldownRounds: 0n },
    ...{ activeFlag: 1n, guardAmount: 0n },
  }
  const expiryRound = (await algodClient.status().do()).lastRound + 1000n
  const argNames = client.appClient.getABIMethod('proposeAdminChange').args.map((arg: { name: string }) => arg.name)
  for (const change of [
    { ...none, changeType: ADM_ADD_MEMBER, memberAddr: second.addr.toString(), memberLabel: 'second' },
    { ...none, changeType: ADM_CHANGE_THRESHOLD, threshold: 2n },
  ]) {
    const values: Record<string, unknown> = { groupId: 1n, change, expiryRound, ensureBudgetValue: 0n }
    const { return: id } = await client.send.proposeAdminChange({
      args: argNames.map((name: string) => values[name]),
      maxFee: algo(0.1),
      coverAppCallInnerTransactionFees: true,
      populateAppCallResources: true,
      suppressLog: true,
    })
    await executeLiveProposal(context, await fetchLiveProposal(context, id.toString()))
  }
  return { ...context, activeAddress: second.addr.toString(), transactionSigner: algosdk.makeBasicAccountTransactionSigner(second) }
}

test.beforeAll(async () => {
  const running = await algodClient.status().do().then(() => true, () => false)
  test.skip(!running, 'AlgoKit LocalNet is not running (algokit localnet start)')
})

for (const hash of CONTRACT_HASHES) {
  test(`proposals on contract ${hash.slice(0, 8)}`, async () => {
    const deployed = await deploySafe(hash)
    const { client, context } = deployed
    const secondContext = await addSecondSigner(deployed)
    const receiver = (await newAccount()).addr.toString()
    const expiryRound = (await algodClient.status().do()).lastRound + 1000n
    const none = new Uint8Array()
    const pay = (amount: bigint) =>
      FLAT_TUPLE_VERSIONS.includes(hash.slice(0, 8))
        ? // The app cannot write this format, only read it.
          client.send.proposeTransactionGroup({
            args: [
              1n,
              [
                [
                  ...[1n, receiver, amount, 0n, ZERO_ADDRESS, 0n, ZERO_ADDRESS, 0n, 0n, ZERO_ADDRESS, 0n, 0n],
                  ...[none, none, none, none, 0n, none, none, none, 0n, 0n, 0n, 'hi'],
                ],
              ],
              expiryRound,
            ],
            maxFee: algo(0.1),
            coverAppCallInnerTransactionFees: true,
            populateAppCallResources: true,
            suppressLog: true,
          })
        : proposeLiveTransactionGroup(context, { groupId: 1n, payload: payment(receiver, amount), expiryRounds: 1000n })
    await pay(100_000n)
    await pay(200_000n)
    await pay(300_000n)

    // Proposals 1 and 2 added the second signer.
    const listed = (await fetchLiveProposals(context)).proposals.slice(0, 3)
    expect(listed.map((p) => [p.id, p.unreadable, p.amount])).toEqual([
      ['5', false, 0.3],
      ['4', false, 0.2],
      ['3', false, 0.1],
    ])
    expect(listed[2].txPreview[0].detail).toContain(receiver)

    expect(listed[2]).toMatchObject({ status: 'pending', approvals: 1, threshold: 2 })
    const toApprove = await fetchLiveProposal(secondContext, '3')
    expect(toApprove.userHasApproved).toBe(false)
    expect(await approveLiveProposal(secondContext, toApprove)).toMatchObject({ status: 'ready', approvals: 2, userHasApproved: true })
    const before = await algodClient.accountInformation(receiver).do()
    await expect(executeLiveProposal(context, { ...listed[2], description: 'something else' })).rejects.toThrow('changed since review')
    await executeLiveProposal(context, await fetchLiveProposal(context, '3'))
    expect((await algodClient.accountInformation(receiver).do()).amount - before.amount).toBe(100_000n)
    expect((await cancelLiveProposal(context, '4')).status).toBe('cancelled')
    expect((await fetchLiveProposals(context)).proposals.slice(0, 3).map((p) => p.status)).toEqual(['pending', 'cancelled', 'executed'])
  })
}

test('a pruned proposal does not hide the others', async () => {
  const { client, context } = await deploySafe(LATEST_CONTRACT_HASH)
  const receiver = context.activeAddress
  for (const amount of [1n, 2n]) {
    await proposeLiveTransactionGroup(context, {
      groupId: 1n,
      payload: payment(receiver, amount),
      expiryRounds: 1000n,
      executeNow: amount === 1n,
    })
  }
  await client.send.pruneProposal({ args: [1n, 0n], populateAppCallResources: true, coverAppCallInnerTransactionFees: true, maxFee: algo(0.1), suppressLog: true })
  const { proposals, missingIds } = await fetchLiveProposals(context)
  expect(proposals.map((p) => p.id)).toEqual(['2'])
  expect(missingIds).toEqual(['1'])
})

test('sends assets to outside addresses, which needs more references than one call has', async () => {
  const { owner, client, context } = await deploySafe(LATEST_CONTRACT_HASH)
  const receivers = await Promise.all([newAccount(), newAccount(), newAccount()])
  const safe = client.appAddress.toString()
  const propose = (payload: ReturnType<typeof toSafeTxnGroup>, executeNow = true) =>
    proposeLiveTransactionGroup(context, { groupId: 1n, payload, expiryRounds: 1000n, executeNow })
  const assetIds: bigint[] = []
  for (const receiver of receivers) {
    const { assetId } = await algorand.send.assetCreate({ sender: owner.addr, total: 1000n, assetName: `asset ${assetIds.length}`, suppressLog: true })
    await propose(transfer(assetId, safe, 0n))
    await algorand.send.assetTransfer({ sender: owner.addr, receiver: safe, assetId, amount: 100n, suppressLog: true })
    await algorand.send.assetOptIn({ sender: receiver.addr, assetId, suppressLog: true })
    assetIds.push(assetId)
  }
  const balance = async (index: number) => (await algorand.asset.getAccountInformation(receivers[index].addr, assetIds[index])).balance
  const send = (index: number) => transfer(assetIds[index], receivers[index].addr.toString(), 7n)

  const direct = await propose(send(0))
  expect(direct).toMatchObject({ proposalId: '4', executed: true })
  expect(await balance(0)).toBe(7n)

  // Three assets to three accounts need two more calls.
  await propose([...send(0), ...send(1), ...send(2)])
  expect(await Promise.all([0, 1, 2].map(balance))).toEqual([14n, 7n, 7n])

  const { proposalId } = await propose([...send(0), ...send(1), ...send(2)], false)
  // Little ALGO is enough: the fee caps used in the simulation must not add up to much more than the real fee.
  const account = await algorand.account.getInformation(owner.addr)
  const surplus = account.balance.microAlgo - account.minBalance.microAlgo - 300_000n
  await algorand.send.payment({ sender: owner.addr, receiver: receivers[0].addr, amount: microAlgo(surplus), suppressLog: true })
  const { proposal } = await executeLiveProposal(context, await fetchLiveProposal(context, proposalId))
  expect(proposal.status).toBe('executed')
  expect(await Promise.all([0, 1, 2].map(balance))).toEqual([21n, 14n, 14n])
})
