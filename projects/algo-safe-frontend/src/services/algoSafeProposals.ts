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
  hasSenderlessPayloads,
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
  createRekeySafeTxn,
  createPaymentSafeTxn,
  createKeyRegSafeTxn,
  createAssetSafeTxn,
  createAssetConfigSafeTxn,
  createAppCallSafeTxn,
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
  toSafeTxnTuple,
  type AdminChange,
  type Proposal as ContractProposal,
} from 'algo-safe'
import type { AppCallMethodCall } from '@algorandfoundation/algokit-utils/types/composer'
import algosdk, { type TransactionSigner } from 'algosdk'
import i18n, { currentLocale } from '../i18n/instance'
import type { AssetMetadata } from '../lib/assetMetadata'
import { fmtUnits } from '../lib/format'
import { readAssetUnits, resolveAssetMetadata } from '../lib/assetMetadata'
import { formatUnits } from '../lib/onChainSafe'
import { addMissingSender, payloadForVersion } from '../lib/payloadLayout'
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
const METHOD_EXECUTE_PROPOSAL_WITH_BUDGET = 'executeProposal(uint64,uint64)void'
// Opcode-budget headroom for on-chain execution's decode/validate/stage passes.
// Every ~700 requested spawns one opup inner call (one min fee each), so keep this
// as tight as the contract e2e suite proves sufficient — larger values directly
// overcharge the caller. 6000 matches the value the e2e tests execute with.
const EXECUTION_ENSURE_BUDGET = 6000n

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

  const client = algorand.client.getTypedAppClientById(getClient(clientVersion ?? 'latest'), {
    appId: BigInt(safe.appId),
    defaultSender: sender,
  })
  return {
    client,
    clientVersion,
    isLatest,
    // 1 before v1.2.0: (proposalId). 2 before v1.7.0: (proposalId, ensureBudgetValue).
    // 3 since: (proposalId, expectedPayloadVersion, ensureBudgetValue).
    approveArgCount: client.appClient.getABIMethod('approveProposal').args.length,
  }
}

type SafeClient = Awaited<ReturnType<typeof buildAppClient>>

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
  if (asset.decimalsUnknown) return tr('service.admin.baseUnits', { amount: fmtUnits(amount, 0), asset: formatAssetLabel(asset) })
  // With the asset ID: anyone can create an ASA with a well-known symbol.
  return `${fmtUnits(amount, asset.decimals)} ${formatAssetLabel(asset)}`
}

/** The contract treats a limit of 0 as no limit, so never show approvers a plain 0. */
function formatLimit(limit: bigint, asset: AssetMetadata) {
  return limit === 0n ? `∞ ${formatAssetLabel(asset)}` : formatAssetAmount(limit, asset)
}

function formatAssetLabel(asset: AssetMetadata) {
  if (asset.isNative) return asset.symbol
  const id = `ASA ${asset.assetId}`
  // No spaces: a symbol such as "000 USDC" would read as part of the amount before it.
  const symbol = /^\p{L}[\p{L}\p{N}.$_-]*$/u.test(asset.symbol) ? asset.symbol : quoteText(asset.symbol)
  return asset.symbol === id ? id : `${symbol} (${id})`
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

/** Names on the chain are chosen by the asset's creator: anything but a plain name is quoted. */
function cleanName(name: string) {
  return /^\p{L}[\p{L}\p{N} .$_-]*$/u.test(name) ? name : quoteText(name)
}

/** A close-out sends everything that is left, whatever amount the transfer names, so both lines must say so. */
function withCloseOut(line: TxLine, closes: bigint, closeTo: string): TxLine {
  if (closes === 0n) return line
  return {
    ...line,
    value: undefined,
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

export function createAssetResolver(algodClient: algosdk.Algodv2, safe: Safe) {
  const cache = new Map<number, Promise<AssetMetadata>>()

  return (assetId: number) => {
    const existing = cache.get(assetId)
    if (existing) return existing

    const pending = resolveAssetMetadata(algodClient, assetId, safe.network)
    cache.set(assetId, pending)
    return pending
  }
}

// Since v1.4 every queued transaction is a tagged `(txType, data)` envelope, where `data` is the ARC4-encoded
// per-type payload. The earliest contracts return a flat 24-field tuple instead — see `LegacyTxTuple`.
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

type TxLineResolver = { safeAddress: string; resolveAsset: (assetId: number) => Promise<AssetMetadata> }

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

/** Decodes a payload and checks that it encodes back to the same bytes, so that we never show guessed fields. */
function decodeStrict<T>(data: Uint8Array, decode: (data: Uint8Array) => T, encode: (value: T) => { data: Uint8Array }): T {
  const value = decode(data)
  if (!sameBytes(encode(value).data, data)) throw new Error('Unexpected payload encoding')
  return value
}

const ON_COMPLETION = ['NoOp', 'OptIn', 'CloseOut', 'ClearState', 'UpdateApplication', 'DeleteApplication']

const joinDetails = (...parts: (string | false)[]) => parts.filter(Boolean).join(' · ')
/** The complete note, since a bridge or exchange may act on it. Quotes, line breaks and invisible characters are escaped. */
const noteDetail = (note: string) =>
  note !== '' &&
  tr('service.tx.note', {
    note: JSON.stringify(note).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`),
  })

/**
 * Describes one queued transaction to the people who approve it. Everything that decides where funds or control go
 * must be in the text, with full addresses in `detail`. Throws on anything it cannot describe.
 */
export async function mapEnvelopeTxLine(
  [txType, rawData]: EnvelopeTxTuple,
  { safeAddress, resolveAsset }: TxLineResolver,
): Promise<TxLine> {
  const data = Uint8Array.from(rawData)
  // WalletConnect requests name the safe's own address as the sender instead of leaving it empty.
  const isSafe = (address: string) => address === ZERO_ADDR || address === safeAddress
  const senderDetail = (sender: string) => !isSafe(sender) && tr('service.tx.fromAccount', { sender })

  if (txType === TX_PAYMENT) {
    const { sender, receiver, amount, hasClose, closeRemainderTo, note } = decodeStrict(data, decodePaymentTxn, createPaymentSafeTxn)
    const params = { amount: formatAlgo(amount), receiver: ellipseAddress(receiver), sender: ellipseAddress(sender) }
    const line: TxLine = {
      type: 'pay',
      summary: isSafe(sender) ? tr('service.tx.paySummary', params) : tr('service.tx.paySummaryRekeyed', params),
      detail: joinDetails(receiver, senderDetail(sender), noteDetail(note)),
      value: { amount: Number(amount) / 1_000_000, asset: 'ALGO' },
    }
    return withCloseOut(line, hasClose, closeRemainderTo)
  }

  if (txType === TX_ASSET) {
    const { sender, xferAsset, assetReceiver, assetAmount, hasClose, assetCloseTo, note } = decodeStrict(
      data,
      decodeAssetTxn,
      createAssetSafeTxn,
    )
    const asset = await resolveAsset(Number(xferAsset))

    if (assetAmount === 0n && assetReceiver === safeAddress && isSafe(sender) && hasClose === 0n) {
      return {
        type: 'axfer',
        summary: tr('service.tx.optInSummary', { asset: formatAssetLabel(asset) }),
        detail: joinDetails(tr('service.tx.optInDetail', { name: cleanName(asset.name), address: safeAddress }), noteDetail(note)),
      }
    }

    const params = {
      amount: formatAssetAmount(assetAmount, asset),
      receiver: ellipseAddress(assetReceiver),
      sender: ellipseAddress(sender),
    }
    const line: TxLine = {
      type: 'axfer',
      summary: isSafe(sender) ? tr('service.tx.transferSummary', params) : tr('service.tx.transferSummaryRekeyed', params),
      detail: joinDetails(cleanName(asset.name), assetReceiver, senderDetail(sender), noteDetail(note)),
      value:
        assetAmount > 0n && !asset.decimalsUnknown
          ? { amount: Number(formatUnits(assetAmount, asset.decimals)), asset: formatAssetLabel(asset) }
          : undefined,
    }
    return withCloseOut(line, hasClose, assetCloseTo)
  }

  if (txType === TX_REKEY) {
    const { sender, rekeyTo, note } = decodeStrict(data, decodeRekeyTxn, createRekeySafeTxn)
    return {
      type: 'rekey',
      summary: isSafe(sender)
        ? tr('service.tx.rekeySafeSummary', { to: ellipseAddress(rekeyTo) })
        : tr('service.tx.rekeyAccountSummary', { account: ellipseAddress(sender), to: ellipseAddress(rekeyTo) }),
      detail: joinDetails(rekeyTo, senderDetail(sender), noteDetail(note)),
    }
  }

  if (txType === TX_APP) {
    const { appId, onCompletion, appArgs, accounts, foreignApps, foreignAssets, note } = decodeStrict(
      data,
      decodeAppTxn,
      createAppCallSafeTxn,
    )
    const action = ON_COMPLETION[Number(onCompletion)]
    if (!action) throw new Error('Unknown app call type')
    return {
      type: 'appl',
      summary: `${tr('service.tx.callApp', { appId: appId.toString() })}${onCompletion === 0n ? '' : ` (${action})`}`,
      detail: joinDetails(tr('service.tx.arguments', { count: appArgs.length }), noteDetail(note)),
      appCall: { appId, sender: safeAddress, appArgs, accounts, foreignApps, foreignAssets },
    }
  }

  if (txType === TX_ACFG) {
    const config = decodeStrict(data, decodeAssetConfigTxn, createAssetConfigSafeTxn)
    const { configAsset, manager, reserve, freeze, clawback } = config
    // The protocol allows 19 decimals at most, and formatting a huge number of them would freeze the page.
    if (config.decimals > 19n) throw new Error('Invalid asset decimals')
    const id = configAsset.toString()
    const givenName = config.assetName || config.unitName
    // The contract ignores the names in the payload for an existing asset, so show the name on the chain.
    const label =
      configAsset !== 0n
        ? cleanName((await resolveAsset(Number(configAsset))).name)
        : givenName
          ? quoteText(givenName)
          : tr('service.newAsset')
    // Protocol rule: an asset-config on an existing asset whose four role addresses are all empty is a
    // DESTROY, not a reconfigure (2026-10-15 audit L-02) - never present it as a harmless role change.
    const isDestroy = configAsset !== 0n && [manager, reserve, freeze, clawback].every((role) => role === ZERO_ADDR)
    const role = (address: string) => (address === ZERO_ADDR ? tr('service.none') : address)
    return {
      type: 'acfg',
      summary:
        configAsset === 0n
          ? tr('service.tx.createAsset', { label })
          : isDestroy
            ? tr('service.tx.destroyAsset', { id })
            : tr('service.tx.reconfigureAsset', { id }),
      detail: joinDetails(
        label,
        configAsset === 0n && tr('service.tx.assetSupply', { total: fmtUnits(config.total, Number(config.decimals)) }),
        configAsset === 0n && config.defaultFrozen !== 0n && tr('service.tx.assetFrozen'),
        !isDestroy &&
          tr('service.tx.assetRoles', { manager: role(manager), reserve: role(reserve), freeze: role(freeze), clawback: role(clawback) }),
        noteDetail(config.note),
      ),
    }
  }

  if (txType === TX_KEYREG) {
    const { online, voteKey, voteFirst, voteLast } = decodeStrict(data, decodeKeyRegTxn, createKeyRegSafeTxn)
    if (online === 0n) return { type: 'keyreg', summary: tr('service.tx.takeOffline'), detail: safeAddress }
    return {
      type: 'keyreg',
      summary: tr('service.tx.registerKeys'),
      detail: joinDetails(
        tr('service.tx.rounds', { first: voteFirst.toString(), last: voteLast.toString() }),
        tr('service.tx.voteKey', { key: algosdk.bytesToBase64(Uint8Array.from(voteKey)) }),
      ),
    }
  }

  throw new Error(`Unknown transaction type ${txType}`)
}

/** Turns the flat tuple of the earliest contracts into today's envelope, so that one mapper describes both. */
function legacyToEnvelope(tx: LegacyTxTuple): EnvelopeTxTuple {
  const [txType, receiver, amount, hasClose, closeRemainderTo, xferAsset, assetReceiver, assetAmount, hasAssetClose, assetCloseTo] = tx
  const [appId, numArgs, arg0, arg1, arg2, arg3, online, voteKey, selectionKey, stateProofKey] = tx.slice(10) as [
    bigint,
    bigint,
    Uint8Array,
    Uint8Array,
    Uint8Array,
    Uint8Array,
    bigint,
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ]
  const [voteFirst, voteLast, voteKeyDilution, note] = tx.slice(20) as [bigint, bigint, bigint, string]
  switch (txType) {
    case TX_PAYMENT:
      return toSafeTxnTuple(createPaymentSafeTxn({ sender: ZERO_ADDR, receiver, amount, hasClose, closeRemainderTo, note }))
    case TX_ASSET:
      return toSafeTxnTuple(
        createAssetSafeTxn({ sender: ZERO_ADDR, xferAsset, assetReceiver, assetAmount, hasClose: hasAssetClose, assetCloseTo, note }),
      )
    case TX_APP: {
      const appArgs = [arg0, arg1, arg2, arg3].slice(0, Number(numArgs))
      return toSafeTxnTuple(
        createAppCallSafeTxn({ appId, onCompletion: 0n, appArgs, accounts: [], foreignApps: [], foreignAssets: [], note }),
      )
    }
    case TX_KEYREG:
      return toSafeTxnTuple(createKeyRegSafeTxn({ online, voteKey, selectionKey, stateProofKey, voteFirst, voteLast, voteKeyDilution }))
    default:
      throw new Error(`Unknown transaction type ${txType}`)
  }
}

function mapTxPreview(txns: TxTuple[], senderless: boolean, resolver: TxLineResolver): Promise<TxLine[]> {
  return Promise.all(
    txns.map(async (tx) => {
      if (tx.length === 2) {
        const envelope = tx as unknown as EnvelopeTxTuple
        return mapEnvelopeTxLine(senderless ? addMissingSender(envelope) : envelope, resolver)
      }
      const line = await mapEnvelopeTxLine(legacyToEnvelope(tx as unknown as LegacyTxTuple), resolver)
      // Flat tuples carry no accounts, apps or assets: such an argument can only be shown as an unresolved index.
      return line.appCall
        ? { ...line, appCall: { ...line.appCall, accounts: undefined, foreignApps: undefined, foreignAssets: undefined } }
        : line
    }),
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
      cooldown: describeCooldown(change.cooldownRounds),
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
    const assetId = Number(change.limitAssetId)
    const asset = formatAssetLabel({ assetId, symbol: units?.symbol ?? `ASA ${assetId}`, name: '', decimals: 0, isNative: assetId === 0 })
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
        cooldown: describeCooldown(change.cooldownRounds),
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

  throw new Error(`Unknown admin change type ${change.changeType}`)
}

const REREAD_DELAY_MS = 1000

/** Reads a missing box once more: a node that lags behind does not have the newest boxes yet. */
async function readWithRetry<T>(read: () => Promise<T | undefined>): Promise<T | undefined> {
  const value = await read()
  if (value !== undefined) return value
  await new Promise((resolve) => setTimeout(resolve, REREAD_DELAY_MS))
  return read()
}

// Since v1.2.0 payloads are read from their boxes, keyed by slot (1..numPayloads). Older contracts have a getter.
async function fetchTransactionGroupPayloads(
  { client, approveArgCount }: SafeClient,
  proposalId: bigint,
  { numPayloads = 0n, totalTxns }: Partial<ContractProposal>,
): Promise<TxTuple[]> {
  // Proposals created before numPayloads existed report 0; they still have slot 1.
  const slots = Array.from({ length: Math.max(1, Number(numPayloads)) }, (_value, index) => BigInt(index + 1))
  if (approveArgCount === 1) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const legacyClient = client as any
    // The getter took (proposalId), then (proposalId, payloadIndex).
    const argCount: number = legacyClient.appClient.getABIMethod('getTransactionGroup').args.length
    const groups = await Promise.all(
      (argCount === 1 ? [1n] : slots).map((slot) => legacyClient.getTransactionGroup({ args: [proposalId, slot].slice(0, argCount) })),
    )
    return groups.flat()
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chunks = await Promise.all(slots.map((slot) => readWithRetry(() => readTransactionGroup(client as any, proposalId, slot))))
  const txns = chunks.flatMap((chunk) => (chunk ?? []) as TxTuple[])
  // Before v1.7.0 there is no count to compare with, so an empty slot cannot be told from a chunk that is not visible
  // yet. Only scripts leave a slot empty. Refuse both, rather than show an incomplete payload as complete.
  if (totalTxns === undefined ? chunks.includes(undefined) : BigInt(txns.length) !== totalTxns) throw new Error('Incomplete payload')
  return txns
}

async function readProposalContents(
  safeClient: SafeClient,
  proposalId: bigint,
  contractProposal: ContractProposal,
  safe: Safe,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
  algodClient: algosdk.Algodv2,
): Promise<Pick<Proposal, 'title' | 'description' | 'txPreview' | 'amount' | 'asset'>> {
  if (contractProposal.payloadType !== PAYLOAD_TRANSACTION_GROUP) {
    const change = (await safeClient.client.state.box.adminPayloads.value(proposalId)) as AdminChange
    return deriveAdminChangePresentation(change, contractProposal, resolveAsset, algodClient)
  }
  const txns = await fetchTransactionGroupPayloads(safeClient, proposalId, contractProposal)
  const txPreview = await mapTxPreview(txns, hasSenderlessPayloads(safeClient.clientVersion), { safeAddress: safe.address, resolveAsset })
  return {
    title: deriveHeadline(txPreview, contractProposal.payloadType),
    description: deriveDescription(contractProposal, txPreview),
    txPreview,
    ...(txPreview.length === 1 ? txPreview[0].value : undefined),
  }
}

/** Undefined when the proposal does not exist (any more): a finished one can be pruned. */
async function hydrateProposal(
  safeClient: SafeClient,
  proposalId: bigint,
  currentRound: bigint,
  safe: Safe,
  resolveAsset: (assetId: number) => Promise<AssetMetadata>,
  algodClient: algosdk.Algodv2,
  activeAddress?: string | null,
) {
  // The client type unions every contract version, so the box readers need a cast.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = safeClient.client as any
  // The type is the latest struct; older contracts lack its newer fields.
  const contractProposal = await readWithRetry(() => readProposal(client, proposalId))
  if (!contractProposal) return undefined
  // Only open proposals are checked; contracts before v1.4.0 have no epoch.
  const epochAtCreation = contractProposal.status <= STATUS_READY ? contractProposal.epochAtCreation : undefined
  const groupEpoch = epochAtCreation === undefined ? undefined : (await readSignerGroup(client, contractProposal.groupId))?.membershipEpoch
  const userHasApproved = activeAddress ? await readHasApproved(client, proposalId, activeAddress) : false

  // A payload that cannot be read or decoded must never look like a complete proposal.
  const contents = await readProposalContents(safeClient, proposalId, contractProposal, safe, resolveAsset, algodClient).catch(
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

/** `missingIds` were pruned after they finished, or the node does not have them yet. The two look the same. */
export async function fetchLiveProposals(context: Omit<ProposalContext, 'transactionSigner'>) {
  const safeClient = await buildAppClient(context)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { nextProposalId } = await readSafeConfig(safeClient.client as any)
  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const currentRound = getCurrentRound(status)
  const resolveAsset = createAssetResolver(context.algodClient, context.safe)

  const proposalIds = Array.from({ length: Number(nextProposalId - 1n) }, (_value, index) => BigInt(index + 1)).reverse()
  const proposals = await Promise.all(
    proposalIds.map((proposalId) =>
      hydrateProposal(safeClient, proposalId, currentRound, context.safe, resolveAsset, context.algodClient, context.activeAddress),
    ),
  )
  return {
    proposals: proposals.filter((proposal) => proposal !== undefined),
    missingIds: proposalIds.filter((_id, index) => proposals[index] === undefined).map(String),
  }
}

export async function fetchLiveProposal(context: Omit<ProposalContext, 'transactionSigner'>, proposalId: string) {
  const safeClient = await buildAppClient(context)
  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const currentRound = getCurrentRound(status)
  const resolveAsset = createAssetResolver(context.algodClient, context.safe)
  const proposal = await hydrateProposal(
    safeClient,
    BigInt(proposalId),
    currentRound,
    context.safe,
    resolveAsset,
    context.algodClient,
    context.activeAddress,
  )
  if (!proposal) throw new Error(tr('service.errors.proposalNotFound', { id: proposalId }))
  return proposal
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

export type ReviewedProposal = Pick<Proposal, 'id' | 'payloadVersion' | 'title' | 'description' | 'txPreview' | 'unreadable'>

const reviewedText = ({ payloadVersion, title, description, txPreview }: ReviewedProposal) =>
  JSON.stringify([payloadVersion, title, description, txPreview], (_key, value) => (typeof value === 'bigint' ? value.toString() : value))

/** Compares the live contents with what the signer was shown, just before sending. */
async function assertUnchanged(context: ProposalContext, reviewed: ReviewedProposal) {
  const live = await fetchLiveProposal(context, reviewed.id)
  if (reviewed.unreadable || live.unreadable || reviewedText(live) !== reviewedText(reviewed)) {
    throw new Error('payload changed since review')
  }
}

/**
 * Approves exactly what the signer was shown. The contract rejects the approval if the live payload version differs
 * from the one sent. The contents are also read once more: a node that lagged behind when the page loaded can have
 * returned an old payload together with the new version number.
 */
export async function approveLiveProposal(context: ProposalContext, reviewed: ReviewedProposal) {
  assertWalletContext(context)
  await assertUnchanged(context, reviewed)
  const proposalId = reviewed.id
  const { client, approveArgCount } = await buildAppClient(context)
  const args = [
    BigInt(proposalId),
    ...(approveArgCount === 3 ? [BigInt(reviewed.payloadVersion ?? 1)] : []),
    ...(approveArgCount > 1 ? [0n] : []),
  ]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (client.send as any).approveProposal({ args, suppressLog: true })
  return fetchLiveProposal(context, proposalId)
}

export async function cancelLiveProposal(context: ProposalContext, proposalId: string) {
  assertWalletContext(context)
  const { client, approveArgCount } = await buildAppClient(context)
  const args = approveArgCount > 1 ? [BigInt(proposalId), 0n] : [BigInt(proposalId)]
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const group = await readSignerGroup(client as any, groupId)
    if (!group) return null
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const isMember = await readIsMember(client as any, groupId, context.activeAddress)
    const groupActive = group.active !== 0n
    const canSelfExecute =
      isLatest && isMember && groupActive && group.threshold === 1n && (group.allowedActions & requiredActions) === requiredActions

    return { canSelfExecute, isMember, threshold: group.threshold, allowedActions: group.allowedActions, groupActive, isLatest }
  } catch {
    return null
  }
}

const VALIDATE_METHOD = algosdk.ABIMethod.fromSignature('validateTxn(uint64,byte[],uint64,uint64,uint64)(uint64,uint64,uint64,address)')
const MAX_CARRIER_CALLS = 3
// Carriers make no inner calls. The simulation charges the whole cap, so a high one would fail for signers with little ALGO.
const CARRIER_MAX_FEE = algo(0.01)

/**
 * Sends a call to the safe. One app call can reference only 8 boxes, accounts, assets and apps. When it needs more,
 * the call goes out in a group with calls to the safe's validator app, which do nothing but carry the other references.
 * AlgoKit finds out before it asks for a signature, so trying again never signs or sends anything twice.
 */
async function sendWithReferences(
  { client }: SafeClient,
  sendAlone: () => Promise<{ txIds: string[]; return?: unknown }>,
  getCall: () => Promise<AppCallMethodCall>,
): Promise<{ txId: string | undefined; returnValue?: unknown }> {
  let limitError: unknown
  try {
    const { txIds, return: returnValue } = await sendAlone()
    return { txId: txIds[0], returnValue }
  } catch (error) {
    if (!isReferenceLimitError(error)) throw error
    limitError = error
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { validatorApp } = await (client.state.global as any).getAll()
  // Contracts before v3.0.0 have no validator.
  if (!validatorApp) throw limitError

  const call = await getCall()
  const { txType, data } = createPaymentSafeTxn({
    ...{ sender: ZERO_ADDR, receiver: client.appAddress.toString(), amount: 0n },
    ...{ hasClose: 0n, closeRemainderTo: ZERO_ADDR, note: '' },
  })
  for (let carriers = 1; ; carriers += 1) {
    const composer = client.algorand.newGroup().addAppCallMethodCall(call)
    for (let index = 0; index < carriers; index += 1) {
      composer.addAppCallMethodCall({
        sender: call.sender,
        appId: BigInt(validatorApp),
        method: VALIDATE_METHOD,
        args: [txType, data, ACT_PAY, 0n, 0n],
        // Two identical transactions cannot be in one group.
        note: `references ${index + 1}`,
        maxFee: CARRIER_MAX_FEE,
      })
    }
    try {
      const { txIds, returns } = await composer.send({
        populateAppCallResources: true,
        coverAppCallInnerTransactionFees: true,
        suppressLog: true,
      })
      return { txId: txIds[0], returnValue: returns?.[0]?.returnValue }
    } catch (error) {
      if (!isReferenceLimitError(error) || carriers === MAX_CARRIER_CALLS) throw error
    }
  }
}

const isReferenceLimitError = (error: unknown) => /reference limit/.test(String(error))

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
  const safeClient = await buildAppClient(context)
  const { client, clientVersion, isLatest } = safeClient
  const executeNow = Boolean(params.executeNow)

  if (executeNow && !isLatest) {
    throw new Error(tr('service.errors.proposeExecuteRequiresLatest'))
  }

  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const expiryRound = getCurrentRound(status) + params.expiryRounds

  const call = {
    args: {
      groupId: params.groupId,
      payload: payloadForVersion(params.payload, clientVersion, context.safe.address),
      expiryRound,
      execute: executeNow,
      ensureBudgetValue: executeNow ? EXECUTION_ENSURE_BUDGET : 0n,
    },
    maxFee: PROPOSAL_MAX_FEE,
  }
  const { txId, returnValue } = await sendWithReferences(
    safeClient,
    () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (client.send as any).proposeTransactionGroup({
        ...call,
        coverAppCallInnerTransactionFees: true,
        populateAppCallResources: true,
        suppressLog: true,
      }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (client.params as any).proposeTransactionGroup(call),
  )

  return { proposalId: returnValue?.toString() ?? '', txId: txId ?? '', executed: executeNow }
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
  const { client, clientVersion } = await buildAppClient(context)

  const status = (await context.algodClient.status().do()) as unknown as Record<string, unknown>
  const expiryRound = getCurrentRound(status) + params.expiryRounds

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const built = await (client.createTransaction as any).proposeTransactionGroup({
    args: {
      groupId: params.groupId,
      payload: payloadForVersion(params.payload, clientVersion, context.safe.address),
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

/** Executes what the signer was shown. Up to v1.2.0 members can add transactions even after others approved. */
export async function executeLiveProposal(
  context: ProposalContext,
  reviewed: ReviewedProposal,
  lifecycle?: ExecuteProposalLifecycle,
): Promise<ExecuteProposalResult> {
  assertWalletContext(context)
  await assertUnchanged(context, reviewed)
  const proposalId = reviewed.id
  const safeClient = await buildAppClient(context)
  const { client, approveArgCount } = safeClient
  const proposalIdValue = BigInt(proposalId)
  const takesBudget = approveArgCount > 1
  const call = {
    method: takesBudget ? METHOD_EXECUTE_PROPOSAL_WITH_BUDGET : METHOD_EXECUTE_PROPOSAL,
    args: takesBudget ? [proposalIdValue, EXECUTION_ENSURE_BUDGET] : [proposalIdValue],
    maxFee: EXECUTION_CALL_FEE,
  }
  // Population adds exactly the boxes, accounts and apps the execution touches. Don't add
  // references by hand: one wrong entry wastes a slot that a full migration batch needs.
  const { txId } = await sendWithReferences(
    safeClient,
    () =>
      client.appClient.send.call({
        ...call,
        populateAppCallResources: true,
        coverAppCallInnerTransactionFees: true,
        skipWaiting: true,
        suppressLog: true,
      } as Parameters<typeof client.appClient.send.call>[0] & { skipWaiting: true }),
    () => client.appClient.params.call(call),
  )

  if (!txId) {
    throw new Error(tr('service.errors.txIdUnknown'))
  }

  lifecycle?.onSubmitted?.({ txId })

  const confirmedRound = await waitForTransactionConfirmation(context.algodClient, txId)
  lifecycle?.onConfirmed?.({ txId, confirmedRound })

  const proposal = await fetchLiveProposal(context, proposalId)
  return { proposal, txId, confirmedRound }
}
