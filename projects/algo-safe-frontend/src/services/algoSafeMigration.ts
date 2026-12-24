import { AlgorandClient } from '@algorandfoundation/algokit-utils'
import { algo } from '@algorandfoundation/algokit-utils'
import {
  ADM_ADD_REKEYED_ADDR,
  ADM_REMOVE_REKEYED_ADDR,
  buildAlgoSafeAppClient,
  checkMigrationTarget,
  deployClonedSafe,
  deployValidator,
  resolveValidatorAppId,
  fetchSafeCloneConfig,
  fetchSafeVersionStatus,
  findUnregisteredRekeyedAddresses,
  getAlgoSafeContractVersion,
  getClient,
  listRekeyedAddresses,
  planMigrationRekey,
  readSignerGroup,
  readSafeMigrationState,
  listAssetGuards,
  type MigrationRekeyPlan,
  type RekeyedAddressRecord,
  type SafeCloneConfig,
  type SafeMigrationState,
  type SafeVersionStatus,
  supportsRekey,
} from 'algo-safe'
import algosdk, { type TransactionSigner } from 'algosdk'
import i18n from '../i18n/instance'
import { readAssetUnits } from '../lib/assetMetadata'
import { formatUnits } from '../lib/onChainSafe'
import { adminChangeArgs } from './adminChange'
import { proposeLiveTransactionGroup, type ProposeTransactionGroupResult } from './algoSafeProposals'
import type { Safe } from './types'

const TX_VALIDITY_WINDOW = 200
const PROPOSAL_MAX_FEE = algo(0.05)
const DEFAULT_EXPIRY_ROUNDS = 2000n

type MigrationContext = {
  algodClient: algosdk.Algodv2
  safe: Safe
  activeAddress?: string | null
  transactionSigner?: TransactionSigner
}

function assertWalletContext(context: MigrationContext) {
  if (!context.activeAddress || !context.transactionSigner) {
    throw new Error(i18n.t('upgrade:service.connectWallet'))
  }
}

export function getSafeUpgradeStatus(context: MigrationContext): Promise<SafeVersionStatus> {
  return fetchSafeVersionStatus(context.algodClient, BigInt(context.safe.appId))
}

export function fetchSafeRekeyedAddresses(context: MigrationContext): Promise<RekeyedAddressRecord[]> {
  return listRekeyedAddresses(context.algodClient, BigInt(context.safe.appId))
}

export type UpgradeGaps = {
  /** Groups with another ID on the new safe, because an earlier group is disabled or dissolved. */
  renumbered: { name: string; oldId: bigint; newId: bigint }[]
  /** Custodian allowances of this safe, in whole tokens, that the new safe does not have. The contract cannot seed them. */
  guards: { groupName: string; groupId: bigint; assetId: bigint; symbol: string; amount: string }[]
}

/**
 * What an upgrade does not carry over: to `newSafeAppId`, or to a safe that is still to be
 * deployed. Returns null when the groups of the two safes do not line up, rather than guessing.
 */
export async function fetchUpgradeGaps(context: MigrationContext, newSafeAppId?: bigint): Promise<UpgradeGaps | null> {
  const { algodClient, safe } = context
  const cloneConfigOf = (appId: bigint) =>
    fetchSafeCloneConfig(algodClient, { appId, address: algosdk.getApplicationAddress(appId).toString() })
  const [{ groups }, newConfig, guards, newGuards] = await Promise.all([
    cloneConfigOf(BigInt(safe.appId)),
    newSafeAppId === undefined ? undefined : cloneConfigOf(newSafeAppId),
    listAssetGuards(algodClient, BigInt(safe.appId)),
    newSafeAppId === undefined ? [] : listAssetGuards(algodClient, newSafeAppId),
  ])

  if (newConfig) {
    const kindOf = ({ seed }: SafeCloneConfig['groups'][number]) => `${seed.groupType} ${seed.name}`
    const kinds = groups.map(kindOf)
    const newKinds = newConfig.groups.map(kindOf)
    const isAligned = kinds.every((kind, index) => kind === newKinds[index])
    // With two groups of the same name, one disabled since the upgrade would shift the match unnoticed,
    // unless both safes still have the same number of groups with the same members.
    const isUnique = new Set(kinds).size === kinds.length && new Set(newKinds).size === newKinds.length
    const describe = (config: SafeCloneConfig['groups']) => JSON.stringify(config.map(({ members }) => members.map(({ addr }) => addr)))
    if (!isAligned || !(isUnique || describe(groups) === describe(newConfig.groups))) return null
  }

  const cloned = groups.map(({ seed, sourceGroupId }, index) => ({
    name: seed.name,
    oldId: sourceGroupId,
    // A fresh clone numbers its groups 1, 2, 3 in list order.
    newId: newConfig?.groups[index].sourceGroupId ?? BigInt(index + 1),
  }))
  const missing = guards.flatMap(({ custodianGroupId, assetId, lockedAmount }) => {
    const group = cloned.find(({ oldId }) => oldId === custodianGroupId)
    const isSet = newGuards.some((guard) => guard.custodianGroupId === group?.newId && guard.assetId === assetId)
    return group && !isSet ? [{ groupName: group.name, groupId: custodianGroupId, assetId, lockedAmount }] : []
  })
  return {
    renumbered: cloned.filter(({ oldId, newId }) => oldId !== newId),
    guards: await Promise.all(
      missing.map(async ({ lockedAmount, ...guard }) => {
        const units = await readAssetUnits(algodClient, guard.assetId)
        const amount = units ? formatUnits(lockedAmount, units.decimals) : '?'
        return { ...guard, symbol: units?.symbol ?? `ASA ${guard.assetId}`, amount }
      }),
    ),
  }
}

/**
 * Accounts rekeyed to the safe but missing from its registry, which an upgrade
 * would strand. Returns undefined when the network has no known indexer.
 */
export async function fetchUnregisteredRekeyedAddresses(
  context: MigrationContext,
  indexerClient: algosdk.Indexer | undefined,
): Promise<string[] | undefined> {
  if (!indexerClient) return undefined
  return findUnregisteredRekeyedAddresses(context.algodClient, indexerClient, BigInt(context.safe.appId))
}

/** What the next migration proposal would move, based on live auth addresses. */
export function fetchMigrationPlan(context: MigrationContext, newSafeAppId: bigint): Promise<MigrationRekeyPlan> {
  return planMigrationRekey(context.algodClient, { appId: BigInt(context.safe.appId), newSafeAppId })
}

/** Whether a migration of the safe has started or finished, read from the chain. */
export function fetchMigrationState(context: MigrationContext): Promise<SafeMigrationState> {
  return readSafeMigrationState(context.algodClient, BigInt(context.safe.appId))
}

const TARGET_PROBLEM_KEYS = {
  'not-a-safe': 'upgrade:errors.notASafe',
  'not-finalized': 'upgrade:errors.notFinalized',
  'already-migrated': 'upgrade:errors.targetMigrated',
  'groups-differ': 'upgrade:errors.groupsDiffer',
  'guards-differ': 'upgrade:errors.guardsDiffer',
  outdated: 'upgrade:errors.targetOutdated',
} as const

/** Refuse a new safe that must not receive custody. */
export async function assertMigrationTarget(context: MigrationContext, newSafeAppId: bigint): Promise<void> {
  const problem = await checkMigrationTarget(context.algodClient, { appId: BigInt(context.safe.appId), newSafeAppId })
  if (problem) throw new Error(i18n.t(TARGET_PROBLEM_KEYS[problem]))
}

export type RekeyedAddressChange = {
  adminGroupId: bigint
  action: 'add' | 'remove'
  address: string
  label?: string
}

export type AdminProposalResult = {
  proposalId: string
  txId: string
}

/**
 * Propose adding or removing an entry of the safe's rekeyed-address registry.
 * Requires the proposing group to hold group-admin privileges; the change
 * applies once the group's threshold approves and someone executes it.
 */
export async function proposeRekeyedAddressChange(context: MigrationContext, params: RekeyedAddressChange): Promise<AdminProposalResult> {
  assertWalletContext(context)

  const senderAddress = algosdk.Address.fromString(context.activeAddress!)
  const algorand = AlgorandClient.fromClients({ algod: context.algodClient }).setDefaultValidityWindow(TX_VALIDITY_WINDOW)
  algorand.setSigner(senderAddress, context.transactionSigner!)

  const clientVersion = await getAlgoSafeContractVersion(context.algodClient, BigInt(context.safe.appId))
  const appClient = algorand.client.getTypedAppClientById(getClient(clientVersion ?? 'latest'), {
    appId: BigInt(context.safe.appId),
    defaultSender: senderAddress,
  })

  const status = await context.algodClient.status().do()
  const expiryRound = BigInt(status.lastRound ?? 0) + DEFAULT_EXPIRY_ROUNDS
  const change = {
    changeType: params.action === 'add' ? ADM_ADD_REKEYED_ADDR : ADM_REMOVE_REKEYED_ADDR,
    memberAddr: params.address.trim(),
    memberLabel: params.label?.trim() ?? '',
  }

  const result = await appClient.send.proposeAdminChange({
    args: adminChangeArgs(params.adminGroupId, change, expiryRound),
    maxFee: PROPOSAL_MAX_FEE,
    coverAppCallInnerTransactionFees: true,
    populateAppCallResources: true,
    suppressLog: true,
  })

  return { proposalId: result.return?.toString() ?? '', txId: result.txIds[0] ?? '' }
}

export type UpgradeSafeResult = {
  appId: bigint
  appAddress: string
  config: SafeCloneConfig
}

/**
 * Step 1 of a safe upgrade: deploy a fresh safe on the latest contract and
 * clone the current safe's configuration (active signer groups with members,
 * policies, privileges, and the rekeyed-address registry) onto it. The
 * connected wallet becomes the new safe's creator and signs the deployment,
 * funding, and seeding calls. Custody does NOT move yet — that happens when
 * the migration rekey proposal (step 2) is approved and executed.
 */
export async function upgradeSafeToLatest(
  context: MigrationContext,
  options: { name?: string; fundMicroAlgo?: bigint } = {},
): Promise<UpgradeSafeResult> {
  assertWalletContext(context)

  if (!supportsRekey(await getAlgoSafeContractVersion(context.algodClient, BigInt(context.safe.appId)))) {
    throw new Error(i18n.t('upgrade:errors.tooOld'))
  }

  // Read this again right before deploying: another admin may have started a migration meanwhile.
  const { custodian, movedAddresses } = await fetchMigrationState(context)
  if (custodian !== algosdk.getApplicationAddress(BigInt(context.safe.appId)).toString() || movedAddresses.length > 0) {
    throw new Error(i18n.t('upgrade:errors.migrationStarted'))
  }

  const config = await fetchSafeCloneConfig(context.algodClient, {
    appId: BigInt(context.safe.appId),
    address: context.safe.address,
  })
  // The cloned safe pins the AlgoSafeTxnValidator library at creation. Use the
  // network's registered validator when one exists; otherwise deploy a fresh
  // one (the on-chain hash check makes any matching deployment equivalent).
  let validatorAppId: bigint
  try {
    validatorAppId = await resolveValidatorAppId(context.algodClient)
  } catch {
    validatorAppId = await deployValidator({
      algodClient: context.algodClient,
      sender: context.activeAddress!,
      signer: context.transactionSigner!,
    })
  }
  const result = await deployClonedSafe({
    algodClient: context.algodClient,
    sender: context.activeAddress!,
    signer: context.transactionSigner!,
    config,
    name: options.name,
    fundMicroAlgo: options.fundMicroAlgo,
    validatorAppId,
  })

  return { ...result, config }
}

/** First round in which the group may execute its next transaction proposal; 0 when no cooldown applies. */
export async function fetchCooldownEndRound(context: MigrationContext, groupId: bigint): Promise<bigint> {
  const client = await buildAlgoSafeAppClient(context.algodClient, context.safe)
  const group = await readSignerGroup(client, groupId)
  // A group that never executed is exempt from its cooldown.
  if (!group || group.cooldownRounds === 0n || group.lastExecutionRound === 0n) return 0n
  return group.lastExecutionRound + group.cooldownRounds
}

/**
 * Step 2 of a safe upgrade: propose the migration rekey on the OLD safe — the
 * registered external addresses, then the old safe's own application account,
 * all to the new safe's application address. A long registry needs several
 * proposals: execute each one and call this again until `isFinal`. Executing the
 * final one irrevocably moves custody to the new safe.
 */
export async function proposeMigrationRekey(
  context: MigrationContext,
  params: { groupId: bigint; newSafeAppId: bigint; expiryRounds?: bigint },
): Promise<ProposeTransactionGroupResult & { isFinal: boolean }> {
  assertWalletContext(context)

  await assertMigrationTarget(context, params.newSafeAppId)
  const { payload, isFinal, missingOnNewSafe, heldElsewhere } = await fetchMigrationPlan(context, params.newSafeAppId)
  if (heldElsewhere.length > 0) {
    throw new Error(i18n.t('upgrade:errors.heldElsewhere'))
  }
  if (missingOnNewSafe.length > 0) {
    throw new Error(i18n.t('upgrade:errors.missingOnNewSafe'))
  }
  // A batch cannot run until the group's cooldown ends, so it must not expire before that.
  const [{ lastRound }, cooldownEnd] = await Promise.all([
    context.algodClient.status().do(),
    fetchCooldownEndRound(context, params.groupId),
  ])
  const cooldownLeft = cooldownEnd > lastRound ? cooldownEnd - lastRound : 0n
  const result = await proposeLiveTransactionGroup(context, {
    groupId: params.groupId,
    payload,
    expiryRounds: cooldownLeft + (params.expiryRounds ?? DEFAULT_EXPIRY_ROUNDS),
  })
  return { ...result, isFinal }
}
