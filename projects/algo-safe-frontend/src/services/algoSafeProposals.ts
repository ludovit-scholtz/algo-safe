import { algo, AlgorandClient } from '@algorandfoundation/algokit-utils'
import {
  ACT_ACFG,
  ACT_APPL,
  ACT_AXFER,
  ACT_KEYREG,
  ACT_PAY,
  ACT_REKEY,
  ADM_ADD_MEMBER,
  ADM_ADD_REKEYED_ADDR,
  ADM_CHANGE_THRESHOLD,
  ADM_CREATE_CUSTODIAN,
  ADM_CREATE_GROUP,
  ADM_DISSOLVE_CUSTODIAN,
  ADM_REMOVE_GUARD,
  ADM_REMOVE_MEMBER,
  ADM_REMOVE_REKEYED_ADDR,
  ADM_SET_ACTIVE,
  ADM_SET_GUARD,
  ADM_SET_PAUSED,
  ADM_SET_POLICY,
  ADM_SET_PRIVILEGES,
  hasModernAbi,
  PRIV_GROUP,
  PRIV_POLICY,
  TX_ACFG,
  TX_APP,
  TX_ASSET,
  TX_KEYREG,
  TX_PAYMENT,
  TX_REKEY,
  MAX_PROPOSAL_LIFETIME_ROUNDS,
  ZERO_ADDR,
  decodeAppTxn,
  decodeAssetConfigTxn,
  decodeAssetTxn,
  decodeKeyRegTxn,
  decodePaymentTxn,
  decodeRekeyTxn,
  getAlgoSafeContractVersion,
  getClient,
  readHasApproved,
  readIsMember,
  readProposal,
  readSafeConfig,
  readSignerGroup,
  readTransactionGroup,
  type AdminChange,
  type Proposal as ContractProposal,
} from 'algo-safe'
import algosdk, { type TransactionSigner } from 'algosdk'
import i18n, { currentLocale } from '../i18n/instance'
import type { AssetMetadata } from '../lib/assetMetadata'
import { fmtUnits } from '../lib/format'
import { readAssetUnits, resolveAssetMetadata } from '../lib/assetMetadata'
import { formatUnits } from '../lib/onChainSafe'
import { ellipseAddress } from '../utils/ellipseAddress'
import { mapStatus, STATUS_READY } from './proposalStatus'
import type { PolicyCheck, Proposal, Safe, TxLine } from './types'

const tr = (key: string, options?: Record<string, unknown>): string => i18n.t(`proposals:${key}`, options ?? {}) as string

const TX_VALIDITY_WINDOW = 200
// Fee *caps* only — actual fees are derived from simulation via
// `coverAppCallInnerTransactionFees`, so callers pay exactly the outer min fee
// plus one min fee per inner transaction (payload staging + opup budget calls).
const EXECUTION_CALL_FEE = algo(0.2)
const PROPOSAL_MAX_FEE = algo(0.05)

const PAYLOAD_TRANSACTION_GROUP = 1n
const METHOD_EXECUTE_PROPOSAL = 'executeProposal(uint64)void'
const METHOD_EXECUTE_PROPOSAL_LATEST = 'executeProposal(uint64,uint64)void'
// Opcode-budget headroom for on-chain execution's decode/validate/stage passes.
// Every ~700 requested spawns one opup inner call (one min fee each), so keep this
// as tight as the contract e2e suite proves sufficient — larger values directly
// overcharge the caller. 6000 matches the value the e2e tests execute with.
const EXECUTION_ENSURE_BUDGET = 6000n

type AlgoSafeClientInstance = InstanceType<ReturnType<typeof getClient>>
// (txType, data) payload envelope entries as returned by readTransactionGroup
// (the getTransactionGroup ABI getter was removed from the contract in v3.0.0).
type TxTuple = NonNullable<Awaited<ReturnType<typeof readTransactionGroup>>>[number]

type ProposalContext = {
  algodClient: algosdk.Algodv2
  safe: Safe
  activeAddress?: string | null
  transactionSigner?: TransactionSigner
}

export type ExecuteProposalLifecycle = {
  onSubmitted?: (payload: { txId: string }) => void
  onConfirmed?: (payload: { txId: string; confirmedRound: number }) => void
}

export type ExecuteProposalResult = {
  proposal: Proposal
  txId: string
  confirmedRound: number
}

async function buildAppClient({ algodClient, safe, activeAddress, transactionSigner }: ProposalContext) {
  const sender = algosdk.Address.fromString(activeAddress ?? safe.address)
  const algorand = AlgorandClient.fromClients({ algod: algodClient }).setDefaultValidityWindow(TX_VALIDITY_WINDOW)

  if (activeAddress && transactionSigner) {
    algorand.setSigner(sender, transactionSigner)
  }

  const clientVersion = await getAlgoSafeContractVersion(algodClient, BigInt(safe.appId))
  // "Latest" here means "modern ABI surface" (v3.0.0+): a hash-equality check
  // against LATEST_CONTRACT_HASH would demote every older-but-ABI-compatible
  // deployment (e.g. v3.0.0 once v3.1.0 ships) to the legacy getter path,
  // which no longer exists on those contracts.
  const isLatest = hasModernAbi(clientVersion)

  return {
    client: algorand.client.getTypedAppClientById(getClient(clientVersion ?? 'latest'), {
      appId: BigInt(safe.appId),
      defaultSender: sender,
    }),
    isLatest,
  }
}

function getCurrentRound(status: Record<string, unknown>) {
  const candidate = status.lastRound ?? status['last-round']
  if (typeof candidate === 'number') return BigInt(candidate)
  if (typeof candidate === 'bigint') return candidate
  if (typeof candidate === 'string' && candidate.trim()) return BigInt(candidate)
  return 0n
}

function formatAlgo(amount: bigint) {
  return new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 6 }).format(Number(amount) / 1_000_000)
}

function formatAssetAmount(amount: bigint, asset: AssetMetadata) {
  // With the asset ID: anyone can create an ASA with a well-known symbol.
  return `${fmtUnits(amount, asset.decimals)} ${formatAssetLabel(asset)}`
}

/** The contract treats a limit of 0 as no limit, so never show approvers a plain 0. */
function formatLimit(limit: bigint, asset: AssetMetadata) {
  return limit === 0n ? `∞ ${formatAssetLabel(asset)}` : formatAssetAmount(limit, asset)
}

function formatAssetLabel(asset: AssetMetadata) {
  return asset.isNative ? asset.symbol : `${asset.symbol} (ASA ${asset.assetId})`
}

/** Text written by the proposer: quoted, on one line and shortened, so that it cannot pass for our own description. */
function quoteText(value: string, maxLength = 40) {
  const text = [
    ...value
      .replace(/[\p{C}\p{Z}]+/gu, ' ')
      .replace(/["“”„«»]/g, "'")
      .trim(),
  ]
  return `“${text.length > maxLength ? `${text.slice(0, maxLength).join('')}…` : text.join('')}”`
}

const quoteNote = (note: string) => quoteText(note, 200)

/** A close-out sends everything that is left, whatever amount the transfer names, so both lines must say so. */
function withCloseOut(line: TxLine, closes: bigint, closeTo: string): TxLine {
  if (closes === 0n) return line
  return {
    ...line,
    summary: `${line.summary} + ${tr('service.tx.closeOut', { closeTo: ellipseAddress(closeTo) })}`,
    detail: `${tr('service.tx.closeOut', { closeTo })} · ${line.detail}`,
  }
}

function humanList(values: string[]) {
  if (values.length === 0) return tr('service.none')
  if (values.length === 1) return values[0]
  return new Intl.ListFormat(currentLocale(), { style: 'long', type: 'conjunction' }).format(values)
}

function describeAllowedActions(mask: bigint) {
  const labels: string[] = []
  if ((mask & ACT_PAY) !== 0n) labels.push(tr('service.actions.pay'))
  if ((mask & ACT_AXFER) !== 0n) labels.push(tr('service.actions.axfer'))
  if ((mask & ACT_APPL) !== 0n) labels.push(tr('service.actions.appl'))
  if ((mask & ACT_KEYREG) !== 0n) labels.push(tr('service.actions.keyreg'))
  if ((mask & ACT_ACFG) !== 0n) labels.push(tr('service.actions.acfg'))
  if ((mask & ACT_REKEY) !== 0n) labels.push(tr('service.actions.rekey'))
  return humanList(labels)
}

function describePrivileges(mask: bigint) {
  const labels: string[] = []
  if ((mask & PRIV_GROUP) !== 0n) labels.push(tr('service.privileges.group'))
  if ((mask & PRIV_POLICY) !== 0n) labels.push(tr('service.privileges.policy'))
  return humanList(labels)
}

function describeMemberType(accountType: bigint) {
  switch (accountType) {
    case 2n:
      return tr('service.memberTypes.multisig')
    case 3n:
      return tr('service.memberTypes.rekeyed')
    case 4n:
      return tr('service.memberTypes.agent')
    case 5n:
      return tr('service.memberTypes.quantum')
    default:
      return tr('service.memberTypes.standard')
  }
}

function describeCooldown(rounds: bigint) {
  return rounds > 0n ? tr('service.cooldown', { count: Number(rounds) }) : tr('service.noCooldown')
}

function createAssetResolver(algodClient: algosdk.Algodv2, safe: Safe) {
  const cache = new Map<number, Promise<AssetMetadata>>()

  return (assetId: number) => {
    const existing = cache.get(assetId)
    if (existing) return existing

    const pending = resolveAssetMetadata(algodClient, assetId, safe.network)
    cache.set(assetId, pending)
    return pending
  }
}

// The latest contract stores every queued transaction as a tagged `(txType, data)`
// envelope, where `data` is the ARC4-encoded per-type payload. Older deployed
// contracts return a flat 24-field tuple instead — see `LegacyTxTuple`.
type EnvelopeTxTuple = [bigint, Uint8Array]
type LegacyTxTuple = [
  bigint, // txType
  string, // receiver
  bigint, // amount
  bigint, // hasClose
  string, // closeRemainderTo
  bigint, // xferAsset
  string, // assetReceiver
  bigint, // assetAmount
  bigint, // hasAssetClose
  string, // assetCloseTo
  bigint, // appId
  bigint, // numArgs
  Uint8Array, // arg0
  Uint8Array, // arg1
  Uint8Array, // arg2
  Uint8Array, // arg3
  bigint, // online
  Uint8Array, // voteKey
  Uint8Array, // selectionKey
  Uint8Array, // stateProofKey
  bigint, // voteFirst
  bigint, // voteLast
  bigint, // voteKeyDilution
  string, // note
]

export async function mapEnvelopeTxLine(
  [txType, data]: EnvelopeTxTuple,
  safeAddress: string,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
): Promise<TxLine> {
  if (txType === TX_PAYMENT) {
    const { sender, receiver, amount, hasClose, closeRemainderTo, note } = decodePaymentTxn(data)
    const summaryParams = { amount: formatAlgo(amount), receiver: ellipseAddress(receiver), sender: ellipseAddress(sender) }
    const line: TxLine = {
      type: 'pay',
      summary: sender !== ZERO_ADDR ? tr('service.tx.paySummaryRekeyed', summaryParams) : tr('service.tx.paySummary', summaryParams),
      detail: note ? tr('service.withNote', { value: receiver, note: quoteNote(note) }) : receiver,
    }
    return withCloseOut(line, hasClose, closeRemainderTo)
  }

  if (txType === TX_ASSET) {
    const { sender, xferAsset, assetReceiver, assetAmount, hasClose, assetCloseTo, note } = decodeAssetTxn(data)
    const asset = await resolveAsset(Number(xferAsset))

    if (assetAmount === 0n && assetReceiver === safeAddress && hasClose === 0n) {
      return {
        type: 'axfer',
        summary: tr('service.tx.optInSummary', { asset: formatAssetLabel(asset) }),
        detail: tr('service.tx.optInDetail', { name: asset.name, address: safeAddress }),
      }
    }

    const transferParams = {
      amount: formatAssetAmount(assetAmount, asset),
      receiver: ellipseAddress(assetReceiver),
      sender: ellipseAddress(sender),
    }
    const line: TxLine = {
      type: 'axfer',
      summary:
        sender !== ZERO_ADDR ? tr('service.tx.transferSummaryRekeyed', transferParams) : tr('service.tx.transferSummary', transferParams),
      detail: note
        ? tr('service.tx.transferDetailNote', { name: asset.name, receiver: assetReceiver, note: quoteNote(note) })
        : tr('service.tx.transferDetail', { name: asset.name, receiver: assetReceiver }),
    }
    return withCloseOut(line, hasClose, assetCloseTo)
  }

  if (txType === TX_REKEY) {
    const { sender, rekeyTo, note } = decodeRekeyTxn(data)
    return {
      type: 'rekey',
      summary:
        sender === ZERO_ADDR
          ? tr('service.tx.rekeySafeSummary', { to: ellipseAddress(rekeyTo) })
          : tr('service.tx.rekeyAccountSummary', { account: ellipseAddress(sender), to: ellipseAddress(rekeyTo) }),
      detail: note ? tr('service.withNote', { value: rekeyTo, note: quoteNote(note) }) : rekeyTo,
    }
  }

  if (txType === TX_APP) {
    const { appId, appArgs, accounts, foreignApps, foreignAssets, note } = decodeAppTxn(data)
    return {
      type: 'appl',
      summary: tr('service.tx.callApp', { appId: appId.toString() }),
      detail: note
        ? tr('service.withNote', { value: tr('service.tx.arguments', { count: appArgs.length }), note: quoteNote(note) })
        : tr('service.tx.arguments', { count: appArgs.length }),
      appCall: { appId, sender: safeAddress, appArgs, accounts, foreignApps, foreignAssets },
    }
  }

  if (txType === TX_ACFG) {
    const { configAsset, assetName, unitName, note, manager, reserve, freeze, clawback } = decodeAssetConfigTxn(data)
    const givenName = assetName || unitName
    const label = givenName
      ? quoteText(givenName)
      : configAsset === 0n
        ? tr('service.newAsset')
        : tr('service.assetNumber', { id: configAsset.toString() })
    // Protocol rule: an asset-config on an existing asset whose four role addresses are all empty is a
    // DESTROY, not a reconfigure (2026-10-15 audit L-02) - never present it as a harmless role change.
    const isDestroy = configAsset !== 0n && [manager, reserve, freeze, clawback].every((role) => role === ZERO_ADDR)
    const summary =
      configAsset === 0n
        ? tr('service.tx.createAsset', { label })
        : isDestroy
          ? tr('service.tx.destroyAsset', { id: configAsset.toString() })
          : tr('service.tx.reconfigureAsset', { id: configAsset.toString() })
    return {
      type: 'acfg',
      summary,
      detail: note ? tr('service.withNote', { value: label, note: quoteNote(note) }) : label,
    }
  }

  if (txType === TX_KEYREG) {
    const { online, voteFirst, voteLast } = decodeKeyRegTxn(data)
    return {
      type: 'keyreg',
      summary: online === 0n ? tr('service.tx.takeOffline') : tr('service.tx.registerKeys'),
      detail: tr('service.tx.rounds', { first: voteFirst.toString(), last: voteLast.toString() }),
    }
  }

  return { type: 'appl', summary: tr('service.tx.unknownType', { type: txType.toString() }), detail: tr('service.tx.unknownTypeDetail') }
}

async function mapLegacyTxLine(
  tx: LegacyTxTuple,
  safeAddress: string,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
): Promise<TxLine> {
  const [
    txType,
    receiver,
    amount,
    hasClose,
    closeRemainderTo,
    xferAsset,
    assetReceiver,
    assetAmount,
    hasAssetClose,
    assetCloseTo,
    appId,
    numArgs,
    arg0,
    arg1,
    arg2,
    arg3,
    online,
    ,
    ,
    ,
    voteFirst,
    voteLast,
    ,
    note,
  ] = tx

  if (txType === TX_PAYMENT) {
    const line: TxLine = {
      type: 'pay',
      summary: tr('service.tx.paySummary', { amount: formatAlgo(amount), receiver: ellipseAddress(receiver) }),
      detail: note ? tr('service.withNote', { value: receiver, note: quoteNote(note) }) : receiver,
    }
    return withCloseOut(line, hasClose, closeRemainderTo)
  }

  if (txType === TX_ASSET) {
    const asset = await resolveAsset(Number(xferAsset))

    if (assetAmount === 0n && assetReceiver === safeAddress && hasAssetClose === 0n) {
      return {
        type: 'axfer',
        summary: tr('service.tx.optInSummary', { asset: formatAssetLabel(asset) }),
        detail: tr('service.tx.optInDetail', { name: asset.name, address: safeAddress }),
      }
    }

    const line: TxLine = {
      type: 'axfer',
      summary: tr('service.tx.transferSummary', { amount: formatAssetAmount(assetAmount, asset), receiver: ellipseAddress(assetReceiver) }),
      detail: note
        ? tr('service.tx.transferDetailNote', { name: asset.name, receiver: assetReceiver, note: quoteNote(note) })
        : tr('service.tx.transferDetail', { name: asset.name, receiver: assetReceiver }),
    }
    return withCloseOut(line, hasAssetClose, assetCloseTo)
  }

  if (txType === TX_APP) {
    const appArgs = [arg0, arg1, arg2, arg3].slice(0, Number(numArgs))
    return {
      type: 'appl',
      summary: tr('service.tx.callApp', { appId: appId.toString() }),
      detail: tr('service.tx.arguments', { count: Number(numArgs) }),
      // Legacy tuples carry no accounts/foreignApps/foreignAssets data — any
      // ARC-4 reference-typed arg can only be shown as an unresolved index.
      appCall: { appId, sender: safeAddress, appArgs },
    }
  }

  return {
    type: 'keyreg',
    summary: online === 0n ? tr('service.tx.takeOffline') : tr('service.tx.registerKeys'),
    detail: tr('service.tx.rounds', { first: voteFirst.toString(), last: voteLast.toString() }),
  }
}

async function mapTxPreview(
  txns: TxTuple[],
  isLatest: boolean,
  safeAddress: string,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
): Promise<TxLine[]> {
  return Promise.all(
    txns.map((tx) =>
      isLatest
        ? mapEnvelopeTxLine(tx as unknown as EnvelopeTxTuple, safeAddress, resolveAsset)
        : mapLegacyTxLine(tx as unknown as LegacyTxTuple, safeAddress, resolveAsset),
    ),
  )
}

function deriveHeadline(txPreview: TxLine[], payloadType: bigint) {
  if (txPreview.length > 0) return txPreview[0].summary
  if (payloadType === PAYLOAD_TRANSACTION_GROUP) return tr('service.headline.transactionGroup')
  return tr('service.headline.admin')
}

function deriveDescription(contractProposal: ContractProposal, txPreview: TxLine[]) {
  const actionSummary =
    txPreview.length === 1
      ? txPreview[0].detail
      : [
          tr('service.queued', { count: txPreview.length }),
          ...txPreview.map((tx, index) => `${index + 1}. ${tx.summary} (${tx.detail})`),
        ].join(' ')
  return tr('service.description', {
    groupId: contractProposal.groupId.toString(),
    proposer: ellipseAddress(contractProposal.proposer),
    summary: actionSummary,
  })
}

async function deriveAmount(txns: TxTuple[], isLatest: boolean, resolveAsset: (assetId: number) => Promise<AssetMetadata>) {
  if (txns.length !== 1) return undefined

  if (isLatest) {
    const [txType, data] = txns[0] as unknown as EnvelopeTxTuple
    if (txType === TX_PAYMENT) {
      const { amount, hasClose } = decodePaymentTxn(data)
      if (hasClose !== 0n) return undefined
      return { amount: Number(amount) / 1_000_000, asset: 'ALGO' }
    }
    if (txType === TX_ASSET) {
      const { xferAsset, assetAmount, hasClose } = decodeAssetTxn(data)
      if (assetAmount > 0n && hasClose === 0n) {
        const asset = await resolveAsset(Number(xferAsset))
        return { amount: Number(formatUnits(assetAmount, asset.decimals)), asset: asset.symbol }
      }
    }
    return undefined
  }

  const [txType, , amount, hasClose, , xferAsset, , assetAmount, hasAssetClose] = txns[0] as unknown as LegacyTxTuple
  if (hasClose !== 0n || hasAssetClose !== 0n) return undefined

  if (txType === TX_PAYMENT) return { amount: Number(amount) / 1_000_000, asset: 'ALGO' }
  if (txType === TX_ASSET && assetAmount > 0n) {
    const asset = await resolveAsset(Number(xferAsset))
    return { amount: Number(formatUnits(assetAmount, asset.decimals)), asset: asset.symbol }
  }
  return undefined
}

// Descriptions show full addresses: approvers cannot check a shortened one.
export async function deriveAdminChangePresentation(
  change: AdminChange,
  contractProposal: ContractProposal,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
  algodClient: algosdk.Algodv2,
): Promise<{ title: string; description: string; txPreview: TxLine[] }> {
  const id = change.targetGroupId.toString()
  const entry = (title: string, description: string) => ({
    title,
    description,
    txPreview: [{ type: 'appl' as const, summary: title, detail: description }],
  })

  if (change.changeType === ADM_CREATE_GROUP) {
    const asset = await resolveAsset(Number(change.limitAssetId ?? 0n))
    const title = tr('service.admin.createTitle', {
      name: change.groupName ? quoteText(change.groupName) : `#${contractProposal.groupId.toString()}`,
    })
    const description = tr('service.admin.createDescription', {
      name: change.groupName ? quoteText(change.groupName) : tr('service.admin.untitledGroup'),
      threshold: change.threshold.toString(),
      member: change.memberAddr,
      actions: describeAllowedActions(change.allowedActions),
      privileges: describePrivileges(change.adminPrivileges),
      asset: formatAssetLabel(asset),
      daily: formatLimit(change.dailyLimit, asset),
      monthly: formatLimit(change.monthlyLimit, asset),
    })
    return entry(title, description)
  }

  if (change.changeType === ADM_ADD_MEMBER) {
    return entry(
      tr('service.admin.addMemberTitle', { id }),
      tr('service.admin.addMemberDescription', {
        label: change.memberLabel ? quoteText(change.memberLabel) : tr('service.admin.memberFallback'),
        address: change.memberAddr,
        id,
        type: describeMemberType(change.memberType),
      }),
    )
  }

  if (change.changeType === ADM_REMOVE_MEMBER) {
    return entry(
      tr('service.admin.removeMemberTitle', { id }),
      tr('service.admin.removeMemberDescription', { address: change.memberAddr, id }),
    )
  }

  if (change.changeType === ADM_CHANGE_THRESHOLD) {
    return entry(
      tr('service.admin.thresholdTitle', { id }),
      tr('service.admin.thresholdDescription', { count: Number(change.threshold), id }),
    )
  }

  if (change.changeType === ADM_SET_POLICY) {
    const asset = await resolveAsset(Number(change.limitAssetId ?? 0n))
    return entry(
      tr('service.admin.policyTitle', { asset: formatAssetLabel(asset), id }),
      tr('service.admin.policyDescription', {
        id,
        asset: formatAssetLabel(asset),
        actions: describeAllowedActions(change.allowedActions),
        daily: formatLimit(change.dailyLimit, asset),
        monthly: formatLimit(change.monthlyLimit, asset),
        cooldown: describeCooldown(change.cooldownRounds),
      }),
    )
  }

  if (change.changeType === ADM_SET_PRIVILEGES) {
    return entry(
      tr('service.admin.privilegesTitle', { id }),
      tr('service.admin.privilegesDescription', { id, privileges: describePrivileges(change.adminPrivileges) }),
    )
  }

  if (change.changeType === ADM_SET_ACTIVE) {
    return change.activeFlag === 0n
      ? entry(tr('service.admin.disableTitle', { id }), tr('service.admin.disableDescription', { id }))
      : entry(tr('service.admin.enableTitle', { id }), tr('service.admin.enableDescription', { id }))
  }

  if (change.changeType === ADM_SET_GUARD || change.changeType === ADM_REMOVE_GUARD) {
    // Read straight from the chain: with guessed decimals the shown amount could be wrong.
    const units = await readAssetUnits(algodClient, change.limitAssetId)
    const assetName = `ASA ${change.limitAssetId}`
    const asset = change.limitAssetId === 0n ? 'ALGO' : units && units.symbol !== assetName ? `${units.symbol} (${assetName})` : assetName
    if (change.changeType === ADM_REMOVE_GUARD) {
      return entry(tr('service.admin.removeGuardTitle', { id, asset }), tr('service.admin.removeGuardDescription', { id, asset }))
    }
    const amount = units
      ? `${fmtUnits(change.guardAmount, units.decimals)} ${asset}`
      : tr('service.admin.baseUnits', { amount: fmtUnits(change.guardAmount, 0), asset })
    return entry(tr('service.admin.setGuardTitle', { id, amount }), tr('service.admin.setGuardDescription', { id, amount }))
  }

  if (change.changeType === ADM_CREATE_CUSTODIAN) {
    const name = change.groupName ? quoteText(change.groupName) : tr('service.admin.untitledGroup')
    return entry(
      tr('service.admin.createCustodianTitle', { name }),
      tr('service.admin.createCustodianDescription', {
        name,
        member: change.memberAddr,
        actions: describeAllowedActions(change.allowedActions),
      }),
    )
  }

  if (change.changeType === ADM_DISSOLVE_CUSTODIAN) {
    return entry(tr('service.admin.dissolveTitle', { id }), tr('service.admin.dissolveDescription', { id, member: change.memberAddr }))
  }

  if (change.changeType === ADM_ADD_REKEYED_ADDR || change.changeType === ADM_REMOVE_REKEYED_ADDR) {
    const key = change.changeType === ADM_ADD_REKEYED_ADDR ? 'addRekeyed' : 'removeRekeyed'
    return entry(
      tr(`service.admin.${key}Title`, { address: ellipseAddress(change.memberAddr) }),
      tr(`service.admin.${key}Description`, {
        address: change.memberAddr,
        label: change.memberLabel ? quoteText(change.memberLabel) : tr('service.none'),
      }),
    )
  }

  if (change.changeType === ADM_SET_PAUSED) {
    const key = change.activeFlag === 0n ? 'unpause' : 'pause'
    return entry(tr(`service.admin.${key}Title`), tr(`service.admin.${key}Description`))
  }

  return entry(
    tr('service.admin.fallbackTitle'),
    tr('service.admin.fallbackDescription', {
      groupId: contractProposal.groupId.toString(),
      proposer: ellipseAddress(contractProposal.proposer),
    }),
  )
}

// The latest contract keys payloads by slot (1..numPayloads) and requires the
// payloadIndex (and ensureBudgetValue) args; older contracts only take proposalId.
async function fetchTransactionGroupPayloads(
  client: AlgoSafeClientInstance,
  isLatest: boolean,
  proposalId: bigint,
  numPayloads: bigint,
): Promise<TxTuple[]> {
  if (!isLatest) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (client as any).getTransactionGroup({ args: [proposalId] })
  }

  // Proposals created before numPayloads existed report 0; they still have slot 1.
  // v3.0.0 removed the getTransactionGroup ABI getter — read the payload boxes directly.
  const slots = numPayloads > 0n ? Number(numPayloads) : 1
  const chunks = await Promise.all(
    Array.from({ length: slots }, async (_value, index) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chunk = await readTransactionGroup(client as any, proposalId, BigInt(index + 1))
      return (chunk ?? []) as TxTuple[]
    }),
  )
  return chunks.flat()
}

async function readProposalContents(
  client: AlgoSafeClientInstance,
  isLatest: boolean,
  proposalId: bigint,
  contractProposal: ContractProposal,
  safe: Safe,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
  algodClient: algosdk.Algodv2,
): Promise<Pick<Proposal, 'title' | 'description' | 'txPreview' | 'amount' | 'asset'>> {
  if (contractProposal.payloadType !== PAYLOAD_TRANSACTION_GROUP) {
    const change = (await client.state.box.adminPayloads.value(proposalId)) as AdminChange
    return deriveAdminChangePresentation(change, contractProposal, resolveAsset, algodClient)
  }
  const txns = await fetchTransactionGroupPayloads(client, isLatest, proposalId, contractProposal.numPayloads ?? 0n)
  const txPreview = await mapTxPreview(txns, isLatest, safe.address, resolveAsset)
  return {
    title: deriveHeadline(txPreview, contractProposal.payloadType),
    description: deriveDescription(contractProposal, txPreview),
    txPreview,
    ...(await deriveAmount(txns, isLatest, resolveAsset)),
  }
}

async function hydrateProposal(
  client: AlgoSafeClientInstance,
  isLatest: boolean,
  proposalId: bigint,
  currentRound: bigint,
  safe: Safe,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
  algodClient: algosdk.Algodv2,
  activeAddress?: string | null,
) {
  // v3.0.0 removed the read-only ABI getters — the latest contract is read via
  // box-state readers; older versions still expose the getters. The client type
  // unions every historical contract version, so the legacy calls keep their
  // narrow `as any` cast rather than fighting the union.
  const contractProposal = (
    isLatest
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await readProposal(client as any, proposalId)
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (client as any).getProposal({ args: [proposalId] })
  ) as ContractProposal | undefined
  if (!contractProposal) {
    throw new Error(tr('service.errors.proposalNotFound', { id: proposalId.toString() }))
  }
  // Only open proposals on modern contracts are checked; the others need no extra read.
  const epochAtCreation = isLatest && contractProposal.status <= STATUS_READY ? contractProposal.epochAtCreation : undefined
  const groupEpoch =
    epochAtCreation === undefined
      ? undefined
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (await readSignerGroup(client as any, contractProposal.groupId))?.membershipEpoch
  const userHasApproved = activeAddress
    ? isLatest
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await readHasApproved(client as any, proposalId, activeAddress)
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (client as any).hasApproved({ args: [proposalId, activeAddress] })
    : false

  // A payload that cannot be read or decoded must never look like a complete proposal.
  const contents = await readProposalContents(client, isLatest, proposalId, contractProposal, safe, resolveAsset, algodClient).catch(
    () => undefined,
  )
  const isOpen = contractProposal.status <= STATUS_READY
  const unreadable = isOpen && !contents?.txPreview.length

  return {
    id: proposalId.toString(),
    title: unreadable ? tr('service.unreadableTitle') : (contents?.title ?? deriveHeadline([], contractProposal.payloadType)),
    description: unreadable ? tr('service.unreadable') : (contents?.description ?? deriveDescription(contractProposal, [])),
    unreadable,
    payloadVersion: Number(contractProposal.payloadVersion ?? 1n),
    status: mapStatus({ ...contractProposal, epochAtCreation }, currentRound, groupEpoch),
    approvals: Number(contractProposal.approvalsCount),
    threshold: Number(contractProposal.threshold),
    amount: contents?.amount,
    asset: contents?.asset,
    date: tr('service.expires', { round: contractProposal.expiryRound.toString() }),
    txPreview: contents?.txPreview ?? [],
    policyChecks: [] as PolicyCheck[],
    proposer: contractProposal.proposer,
    groupId: contractProposal.groupId.toString(),
    userHasApproved,
  } satisfies Proposal
}

export async function fetchLiveProposals(context: Omit<ProposalContext, 'transactionSigner'>) {
  const { client, isLatest } = await buildAppClient(context)
  const nextProposalId = isLatest
    ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (await readSafeConfig(client as any)).nextProposalId
    : // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (((await (client as any).getConfig({ args: {} }))[3] ?? 1n) as bigint)
  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const currentRound = getCurrentRound(status)
  const resolveAsset = createAssetResolver(context.algodClient, context.safe)

  const proposalIds = Array.from({ length: Number(nextProposalId - 1n) }, (_value, index) => BigInt(index + 1)).reverse()
  const proposals = await Promise.all(
    proposalIds.map((proposalId) =>
      hydrateProposal(client, isLatest, proposalId, currentRound, context.safe, resolveAsset, context.algodClient, context.activeAddress),
    ),
  )
  return proposals
}

export async function fetchLiveProposal(context: Omit<ProposalContext, 'transactionSigner'>, proposalId: string) {
  const { client, isLatest } = await buildAppClient(context)
  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const currentRound = getCurrentRound(status)
  const resolveAsset = createAssetResolver(context.algodClient, context.safe)
  return hydrateProposal(
    client,
    isLatest,
    BigInt(proposalId),
    currentRound,
    context.safe,
    resolveAsset,
    context.algodClient,
    context.activeAddress,
  )
}

function assertWalletContext(context: ProposalContext) {
  if (!context.activeAddress || !context.transactionSigner) {
    throw new Error(tr('service.errors.connectWallet'))
  }
}

async function waitForTransactionConfirmation(algodClient: algosdk.Algodv2, txId: string) {
  const status = await algodClient.status().do()
  let currentRound = Number(status.lastRound ?? 0)

  for (;;) {
    const pending = await algodClient.pendingTransactionInformation(txId).do()
    const confirmedRound = Number(pending.confirmedRound ?? 0)
    const poolError = String(pending.poolError ?? '')

    if (confirmedRound > 0) {
      return confirmedRound
    }

    if (poolError) {
      throw new Error(poolError)
    }

    currentRound += 1
    await algodClient.statusAfterBlock(currentRound).do()
  }
}

/**
 * `reviewedPayloadVersion` is the version of the payload shown to the signer. Never re-read it here: the contract
 * compares it with the live version, which is what rejects an approval if the proposer added transactions since.
 */
export async function approveLiveProposal(context: ProposalContext, proposalId: string, reviewedPayloadVersion: number) {
  assertWalletContext(context)
  const { client, isLatest } = await buildAppClient(context)
  // approveProposal (v1.7+) takes (proposalId, expectedPayloadVersion, ensureBudgetValue).
  const args = isLatest ? [BigInt(proposalId), BigInt(reviewedPayloadVersion), 0n] : [BigInt(proposalId)]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (client.send as any).approveProposal({ args, suppressLog: true })
  return fetchLiveProposal(context, proposalId)
}

export async function cancelLiveProposal(context: ProposalContext, proposalId: string) {
  assertWalletContext(context)
  const { client, isLatest } = await buildAppClient(context)
  const args = isLatest ? [BigInt(proposalId), 0n] : [BigInt(proposalId)]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (client.send as any).cancelProposal({ args, suppressLog: true })
  return fetchLiveProposal(context, proposalId)
}

export type SelfExecuteCapability = {
  canSelfExecute: boolean
  isMember: boolean
  threshold: bigint
  allowedActions: bigint
  groupActive: boolean
  isLatest: boolean
}

/**
 * Checks whether the connected wallet can propose and execute a transaction
 * group in a single call: latest contract, active 1-of-1 signer group the
 * wallet belongs to, with all `requiredActions` bits enabled.
 */
export async function fetchSelfExecuteCapability(
  context: Omit<ProposalContext, 'transactionSigner'>,
  groupId: bigint,
  requiredActions: bigint,
): Promise<SelfExecuteCapability | null> {
  if (!context.activeAddress) return null

  try {
    const { client, isLatest } = await buildAppClient(context)
    const group = isLatest
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await readSignerGroup(client as any, groupId)
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (client as any).getSignerGroup({ args: [groupId] })
    if (!group) return null
    const isMember = Boolean(
      isLatest
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await readIsMember(client as any, groupId, context.activeAddress)
        : // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (client as any).isMember({ args: [groupId, context.activeAddress] }),
    )
    const groupActive = group.active !== 0n
    const canSelfExecute =
      isLatest && isMember && groupActive && group.threshold === 1n && (group.allowedActions & requiredActions) === requiredActions

    return { canSelfExecute, isMember, threshold: group.threshold, allowedActions: group.allowedActions, groupActive, isLatest }
  } catch {
    return null
  }
}

export type ProposeTransactionGroupResult = {
  proposalId: string
  txId: string
  executed: boolean
}

/** Contract v3.4.0 rejects expiries beyond MAX_PROPOSAL_LIFETIME_ROUNDS; keep the UI inside that range for every safe. */
function assertExpiryRounds(expiryRounds: bigint) {
  if (expiryRounds <= 0n || expiryRounds > MAX_PROPOSAL_LIFETIME_ROUNDS) {
    throw new Error(tr('service.errors.expiryOutOfRange', { max: MAX_PROPOSAL_LIFETIME_ROUNDS.toString() }))
  }
}

/**
 * Submits a transaction-group proposal. With `executeNow` the contract executes
 * it in the same call (proposer auto-approval must satisfy the group threshold).
 * Fees are derived from simulation so the caller covers exactly the inner
 * transactions the call produces; the prepare path needs no extra opcode budget.
 */
export async function proposeLiveTransactionGroup(
  context: ProposalContext,
  params: { groupId: bigint; payload: readonly unknown[]; expiryRounds: bigint; executeNow?: boolean },
): Promise<ProposeTransactionGroupResult> {
  assertWalletContext(context)
  assertExpiryRounds(params.expiryRounds)
  const { client, isLatest } = await buildAppClient(context)
  const executeNow = Boolean(params.executeNow)

  if (executeNow && !isLatest) {
    throw new Error(tr('service.errors.proposeExecuteRequiresLatest'))
  }

  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const expiryRound = getCurrentRound(status) + params.expiryRounds

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await (client.send as any).proposeTransactionGroup({
    args: {
      groupId: params.groupId,
      payload: params.payload,
      expiryRound,
      execute: executeNow,
      ensureBudgetValue: executeNow ? EXECUTION_ENSURE_BUDGET : 0n,
    },
    maxFee: PROPOSAL_MAX_FEE,
    coverAppCallInnerTransactionFees: true,
    populateAppCallResources: true,
    suppressLog: true,
  })

  return { proposalId: result.return?.toString() ?? '', txId: result.txIds[0] ?? '', executed: executeNow }
}

export type PrepareTransactionGroupSignatureResult = {
  signedTxns: Uint8Array[]
  txId: string
}

/**
 * Builds and signs a `proposeTransactionGroup` call without submitting it —
 * used by the WalletConnect wallet-side flow, where the caller decides whether
 * to submit the signed transaction directly or hand it back to the paired dapp
 * as the response to its session request (see WalletConnectPage).
 */
export async function prepareTransactionGroupSignature(
  context: ProposalContext,
  params: { groupId: bigint; payload: readonly unknown[]; expiryRounds: bigint },
): Promise<PrepareTransactionGroupSignatureResult> {
  assertWalletContext(context)
  assertExpiryRounds(params.expiryRounds)
  const { client } = await buildAppClient(context)

  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const expiryRound = getCurrentRound(status) + params.expiryRounds

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const built = await (client.createTransaction as any).proposeTransactionGroup({
    args: {
      groupId: params.groupId,
      payload: params.payload,
      expiryRound,
      execute: false,
      ensureBudgetValue: 0n,
    },
    maxFee: PROPOSAL_MAX_FEE,
  })

  const unsignedTxns: algosdk.Transaction[] = built.transactions
  const signedTxns = await context.transactionSigner!(
    unsignedTxns,
    unsignedTxns.map((_txn, index) => index),
  )

  return { signedTxns, txId: unsignedTxns[unsignedTxns.length - 1].txID() }
}

export async function executeLiveProposal(
  context: ProposalContext,
  proposalId: string,
  lifecycle?: ExecuteProposalLifecycle,
): Promise<ExecuteProposalResult> {
  assertWalletContext(context)
  const { client, isLatest } = await buildAppClient(context)
  const proposalIdValue = BigInt(proposalId)
  const contractProposal = (
    isLatest
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await readProposal(client as any, proposalIdValue)
      : // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (client as any).getProposal({ args: [proposalIdValue] })
  ) as ContractProposal | undefined
  if (!contractProposal) {
    throw new Error(tr('service.errors.proposalNotFound', { id: proposalId }))
  }
  const submissionParams = {
    method: isLatest ? METHOD_EXECUTE_PROPOSAL_LATEST : METHOD_EXECUTE_PROPOSAL,
    args: isLatest ? [proposalIdValue, EXECUTION_ENSURE_BUDGET] : [proposalIdValue],
    maxFee: EXECUTION_CALL_FEE,
    // Population adds exactly the boxes, accounts and apps the execution touches. Don't add
    // references by hand: one wrong entry wastes a slot that a full migration batch needs.
    populateAppCallResources: true,
    coverAppCallInnerTransactionFees: true,
    skipWaiting: true,
    suppressLog: true,
  } as Parameters<typeof client.appClient.send.call>[0] & { skipWaiting: true }

  const submission = await client.appClient.send.call(submissionParams)
  const txId = submission.txIds[0] ?? submission.transactions[0]?.txID()

  if (!txId) {
    throw new Error(tr('service.errors.txIdUnknown'))
  }

  lifecycle?.onSubmitted?.({ txId })

  const confirmedRound = await waitForTransactionConfirmation(context.algodClient, txId)
  lifecycle?.onConfirmed?.({ txId, confirmedRound })

  const proposal = await fetchLiveProposal(context, proposalId)
  return { proposal, txId, confirmedRound }
}
