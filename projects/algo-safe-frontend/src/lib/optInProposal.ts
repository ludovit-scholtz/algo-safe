import { algo, AlgorandClient } from '@algorandfoundation/algokit-utils'
import { createAssetSafeTxn, getAlgoSafeContractVersion, getClient, toSafeTxnGroup } from 'algo-safe'
import algosdk from 'algosdk'
import { getZeroAddress } from './onChainSafe'
import { payloadForVersion } from './payloadLayout'

// Mirrors CreateProposalPage's opt-in branch so the dashboard shortcut produces
// an identical on-chain opt-in proposal (ASA transfer of amount 0 to the safe).
const TX_VALIDITY_WINDOW = 200
// Fee cap only — the actual fee comes from simulation via
// `coverAppCallInnerTransactionFees` (a plain propose has no inner txns, so it
// settles at the network min fee).
const PROPOSAL_MAX_FEE = algo(0.05)

function getCurrentRound(status: Record<string, unknown>) {
  const candidate = status.lastRound ?? status['last-round']
  if (typeof candidate === 'number') return BigInt(candidate)
  if (typeof candidate === 'bigint') return candidate
  if (typeof candidate === 'string' && candidate.trim()) return BigInt(candidate)
  return 0n
}

export async function proposeAssetOptIn(params: {
  algodClient: algosdk.Algodv2
  activeAddress: string
  transactionSigner: algosdk.TransactionSigner
  appId: number
  safeAddress: string
  assetId: number
  groupId?: bigint
  expiryRounds?: bigint
  note?: string
}): Promise<{ proposalId: string; txId: string }> {
  const { algodClient, activeAddress, transactionSigner, appId, safeAddress, assetId } = params
  const groupId = params.groupId ?? 1n
  const expiryRounds = params.expiryRounds ?? 2000n

  const senderAddress = algosdk.Address.fromString(activeAddress)
  const algorand = AlgorandClient.fromClients({ algod: algodClient }).setDefaultValidityWindow(TX_VALIDITY_WINDOW)
  algorand.setSigner(senderAddress, transactionSigner)

  const clientVersion = await getAlgoSafeContractVersion(algodClient, BigInt(appId))
  const appClient = algorand.client.getTypedAppClientById(getClient(clientVersion ?? 'latest'), {
    appId: BigInt(appId),
    defaultSender: senderAddress,
  })

  const status = (await algodClient.status().do()) as unknown as Record<string, unknown>
  const expiryRound = getCurrentRound(status) + expiryRounds

  // The versioned-client union types `payload` as the intersection of every
  // contract version's shape, which no single value satisfies. Our builders
  // always emit the latest layout; convert it for older contracts and cast to the param type.
  const latestPayload = toSafeTxnGroup([
    createAssetSafeTxn({
      sender: getZeroAddress(),
      xferAsset: BigInt(assetId),
      assetReceiver: safeAddress,
      assetAmount: 0n,
      hasClose: 0n,
      assetCloseTo: getZeroAddress(),
      note: params.note ?? 'Opt in to EURD',
    }),
  ])
  const payload = payloadForVersion(latestPayload, clientVersion, safeAddress) as unknown as never[]

  const result = await appClient.send.proposeTransactionGroup({
    // Same union-intersection issue as the payload cast above — narrow cast.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    args: { groupId, payload, expiryRound, execute: false, ensureBudgetValue: 0n } as any,
    maxFee: PROPOSAL_MAX_FEE,
    coverAppCallInnerTransactionFees: true,
    populateAppCallResources: true,
    suppressLog: true,
  })

  return { proposalId: result.return?.toString() ?? '', txId: result.txIds[0] ?? '' }
}
