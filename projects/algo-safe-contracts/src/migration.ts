import { AlgorandClient, microAlgo } from '@algorandfoundation/algokit-utils'
import algosdk, { type TransactionSigner } from 'algosdk'
import { buildAlgoSafeAppClient, listAssetGuards, readMember, readProposal, readSafeConfig, readSignerGroup, type AlgoSafeOnChainRef } from './on-chain'
import { resolveValidatorAppId } from './validator'
import { AlgoSafeFactory } from './latest-client'
import { LATEST_CONTRACT_HASH } from './get-client'
import { getAlgoSafeContractVersion, isOlderContractVersion, MODERN_ABI_CONTRACT_HASHES } from './version'
import { createRekeySafeTxn, toSafeTxnGroup, ZERO_ADDR, type SafeTxnTuple } from './safe-tx'
import { ACT_PAY, ACT_AXFER, ADM_SET_GUARD, GT_CUSTODIAN } from './constants'

// ---------------------------------------------------------------------------
// Safe migration / upgrade helpers.
//
// A safe is upgraded by (1) deploying a fresh safe on the latest contract,
// (2) cloning the old safe's configuration into it through the clone-friendly
// bootstrap path (`bootstrapGroup` / `bootstrapRekeyedAddress` /
// `finalizeBootstrap`), and (3) executing a governed rekey proposal on the old
// safe that rekeys every registered external address — and finally the old
// safe's application account itself — to the new safe's application address.
// After step 3 the new contract controls all funds; the old app remains only
// as an on-chain record.
//
// Funds never move: they stay at the FIRST safe's address, which every later
// safe must keep in its rekeyed-address registry. `fetchSafeCloneConfig` adds
// the source safe's own address for that reason (2026-12-23 audit, M-01).
// ---------------------------------------------------------------------------

const REKEYED_BOX_PREFIX = 'r'.charCodeAt(0)
const ADMIN_PAYLOAD_BOX_PREFIX = new TextEncoder().encode('dp')
// Proposal statuses: 1 active, 2 ready, 3 executed, 4 cancelled.
const STATUS_READY = 2n
const STATUS_EXECUTED = 3n
const MEMBER_BOX_PREFIX = 'm'.charCodeAt(0)
const BOX_PAGE_SIZE = 10_000
// ARC4 encoding of the RekeyedAddress struct: (label, addedRound).
const REKEYED_ADDRESS_CODEC = algosdk.ABIType.from('(string,uint64)')

export type RekeyedAddressRecord = {
  address: string
  label: string
  addedRound: bigint
}

export type SafeGroupSeedRecord = {
  name: string
  threshold: bigint
  adminPrivileges: bigint
  allowedActions: bigint
  limitAssetId: bigint
  dailyLimit: bigint
  monthlyLimit: bigint
  cooldownRounds: bigint
  groupType: bigint // GT_STANDARD=0n, GT_CUSTODIAN=1n
}

export type SafeMemberSeedRecord = {
  addr: string
  accountType: bigint
  label: string
}

export type SafeGroupCloneRecord = {
  /** Group ID on the source safe. The clone numbers its groups 1, 2, 3 in list order. */
  sourceGroupId: bigint
  seed: SafeGroupSeedRecord
  members: SafeMemberSeedRecord[]
}

/** A custodian allowance of the source safe, with the group ID its custodian gets on the clone. */
export type SafeGuardCloneRecord = {
  sourceGroupId: bigint
  newGroupId: bigint
  groupName: string
  assetId: bigint
  lockedAmount: bigint
}

export type SafeCloneConfig = {
  name: string
  groups: SafeGroupCloneRecord[]
  rekeyedAddresses: RekeyedAddressRecord[]
  guards: SafeGuardCloneRecord[]
}

export type SafeVersionStatus = {
  versionHash: string | undefined
  versionLabel: string
  isLatest: boolean
}

function readUint64BigEndian(bytes: Uint8Array) {
  let value = 0n
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte)
  }
  return value
}

function safeRef(appId: bigint | number): AlgoSafeOnChainRef & { appId: bigint } {
  return { appId: BigInt(appId), address: algosdk.getApplicationAddress(BigInt(appId)).toString() }
}

async function listBoxNames(algodClient: algosdk.Algodv2, appId: bigint | number) {
  const response = (await algodClient.getApplicationBoxes(BigInt(appId)).max(BOX_PAGE_SIZE).do()) as {
    boxes?: Array<{ name?: Uint8Array }>
  }
  const boxes = response.boxes ?? []
  // algod's boxes endpoint does not paginate: a result that exactly fills the
  // requested `max` cannot be distinguished from one truncated at that cap, so
  // treat it as ambiguous rather than silently risking a partial read whose
  // consumers (clone/migration tooling) would then act on incomplete data
  // (2026-07-16 audit, L-02).
  if (boxes.length >= BOX_PAGE_SIZE) {
    throw new Error(
      `App ${appId} has at least ${BOX_PAGE_SIZE} boxes; algod's non-paginated boxes endpoint cannot enumerate them ` +
        'reliably at this size. Use the indexer (with next-token pagination) to enumerate boxes for this app instead.',
    )
  }
  return boxes.map((box) => box.name).filter((name): name is Uint8Array => name instanceof Uint8Array)
}

/** Detect the deployed contract version of a safe and whether it is the latest. */
export async function fetchSafeVersionStatus(
  algodClient: algosdk.Algodv2,
  appId: bigint | number,
): Promise<SafeVersionStatus> {
  const versionHash = await getAlgoSafeContractVersion(algodClient, BigInt(appId))
  return {
    versionHash,
    versionLabel: versionHash ? versionHash.slice(0, 12) : 'unknown',
    isLatest: versionHash === LATEST_CONTRACT_HASH,
  }
}

/**
 * List the admin-governed registry of external addresses rekeyed to the safe.
 * Reads the `r`-prefixed boxes directly from algod, so it works without a
 * typed client (and simply returns an empty list on contract versions that
 * predate the registry).
 */
export async function listRekeyedAddresses(
  algodClient: algosdk.Algodv2,
  appId: bigint | number,
): Promise<RekeyedAddressRecord[]> {
  const names = await listBoxNames(algodClient, appId)
  const rekeyedNames = names.filter((name) => name.length === 33 && name[0] === REKEYED_BOX_PREFIX)

  const records = await Promise.all(
    rekeyedNames.map(async (name) => {
      const box = await algodClient.getApplicationBoxByName(BigInt(appId), name).do()
      const [label, addedRound] = REKEYED_ADDRESS_CODEC.decode(box.value) as [string, bigint]
      return {
        address: algosdk.encodeAddress(name.slice(1, 33)),
        label,
        addedRound,
      }
    }),
  )

  return records.sort((left, right) => left.address.localeCompare(right.address))
}

/**
 * Read everything needed to clone a safe's configuration onto a fresh
 * deployment: name, every *active* signer group (threshold, policy,
 * privileges, and members), and the rekeyed-address registry plus the source
 * safe's own address, which the successor will control after the migration.
 * Usage counters, pending proposals, and inactive groups are intentionally not
 * cloned. Custodian guards are listed, but the contract cannot seed them: set
 * them on the new safe by proposal, see `compareClonedSafe`.
 */
export async function fetchSafeCloneConfig(
  algodClient: algosdk.Algodv2,
  safe: AlgoSafeOnChainRef,
): Promise<SafeCloneConfig> {
  const client = await buildAlgoSafeAppClient(algodClient, safe)
  const config = await readSafeConfig(client)
  const name = config.name || 'Algo Safe'
  const nextGroupId = config.nextGroupId

  const boxNames = await listBoxNames(algodClient, safe.appId)
  const memberBoxNames = boxNames.filter((boxName) => boxName.length === 41 && boxName[0] === MEMBER_BOX_PREFIX)

  const groups: SafeGroupCloneRecord[] = []
  for (let groupId = 1n; groupId < nextGroupId; groupId += 1n) {
    const group = await readSignerGroup(client, groupId)
    if (!group || group.active === 0n) continue

    const memberAddresses = memberBoxNames
      .filter((boxName) => readUint64BigEndian(boxName.slice(1, 9)) === groupId)
      .map((boxName) => algosdk.encodeAddress(boxName.slice(9, 41)))

    // Enumerated member boxes must agree with the group's own memberCount —
    // if algod ever truncated the box listing instead of erroring (L-02),
    // this converts a silent partial clone into a loud failure rather than
    // deploying a successor group missing members.
    if (BigInt(memberAddresses.length) !== group.memberCount) {
      throw new Error(
        `Group ${groupId} ("${String(group.name)}") has memberCount=${group.memberCount} but ${memberAddresses.length} ` +
          'member box(es) were enumerated; refusing to clone with a mismatched member set.',
      )
    }

    const members = await Promise.all(
      memberAddresses.map(async (account) => {
        const member = await readMember(client, groupId, account)
        return {
          addr: String(member?.addr ?? account),
          accountType: BigInt(member?.accountType ?? 1n),
          label: String(member?.label ?? ''),
        } satisfies SafeMemberSeedRecord
      }),
    )
    members.sort((left, right) => left.addr.localeCompare(right.addr))

    const groupType = BigInt(group.groupType ?? 0n)
    let allowedActions = BigInt(group.allowedActions)
    // Pre-v3.1.0 safes could create custodian groups holding action bits
    // beyond pay/axfer; cloning them verbatim onto a v3.1.0+ safe reverts
    // mid-migration inside bootstrapGroup, after the new safe is already
    // deployed and funded. Mask at read time so deployClonedSafe never sees
    // an unseedable custodian config (2026-07-16 audit, I-03).
    if (groupType === GT_CUSTODIAN) {
      const sanitized = allowedActions & (ACT_PAY | ACT_AXFER)
      if (sanitized !== allowedActions) {
         
        console.warn(
          `Custodian group ${groupId} ("${String(group.name)}") holds allowedActions=${allowedActions} beyond pay/axfer; ` +
            `masking to ${sanitized} for the clone (custodian groups may only hold ACT_PAY|ACT_AXFER as of v3.1.0).`,
        )
        allowedActions = sanitized
      }
    }

    groups.push({
      sourceGroupId: groupId,
      seed: {
        name: String(group.name),
        threshold: BigInt(group.threshold),
        adminPrivileges: BigInt(group.adminPrivileges),
        allowedActions,
        limitAssetId: BigInt(group.limitAssetId ?? 0n),
        dailyLimit: BigInt(group.dailyLimit),
        monthlyLimit: BigInt(group.monthlyLimit),
        cooldownRounds: BigInt(group.cooldownRounds),
        groupType,
      },
      members,
    })
  }

  // The source safe's own account is rekeyed to the successor by the migration, so
  // the successor must have it registered. Otherwise the next upgrade leaves it (and
  // the treasury it holds) behind, rekeyed to a safe that can no longer act
  // (2026-12-23 audit, M-01).
  const rekeyedAddresses = await listRekeyedAddresses(algodClient, safe.appId)
  const sourceAddress = algosdk.getApplicationAddress(BigInt(safe.appId)).toString()
  if (!rekeyedAddresses.some((record) => record.address === sourceAddress)) {
    rekeyedAddresses.push({ address: sourceAddress, label: `previous safe ${safe.appId}`, addedRound: 0n })
  }

  const guards = (await listAssetGuards(algodClient, safe.appId)).flatMap((guard) => {
    const index = groups.findIndex((group) => group.sourceGroupId === guard.custodianGroupId)
    if (index === -1) return []
    const { assetId, lockedAmount } = guard
    return [
      {
        sourceGroupId: guard.custodianGroupId,
        newGroupId: BigInt(index + 1),
        groupName: groups[index].seed.name,
        assetId,
        lockedAmount,
      },
    ]
  })
  return { name, groups, rekeyedAddresses, guards }
}

export type DeployClonedSafeParams = {
  algodClient: algosdk.Algodv2
  sender: string
  signer: TransactionSigner
  config: SafeCloneConfig
  /** Override the cloned safe's name (defaults to the source safe's name). */
  name?: string
  /** Initial funding for box MBR and future inner transactions. Default 2 ALGO. */
  fundMicroAlgo?: bigint
  /**
   * AlgoSafeTxnValidator app ID to pin at createApplication. When omitted it is
   * resolved from VALIDATOR_DEPLOYMENTS for the connected network. Either way
   * the bytecode hash is verified off-chain here and on-chain by the contract.
   */
  validatorAppId?: bigint | number
}

export type DeployClonedSafeResult = {
  appId: bigint
  appAddress: string
}

/**
 * Deploy a fresh safe on the latest contract and seed it with `config` via the
 * clone-friendly bootstrap path. The caller (creator) signs the deployment,
 * funding payment, one `bootstrapGroup` call per group, one
 * `bootstrapRekeyedAddress` call per registry entry, and the closing
 * `finalizeBootstrap`. Until that final call the new safe accepts no proposals.
 */
export async function deployClonedSafe(params: DeployClonedSafeParams): Promise<DeployClonedSafeResult> {
  const { algodClient, sender, signer, config } = params
  if (config.groups.length === 0) {
    throw new Error('Cannot clone a safe with no active signer groups.')
  }

  const algorand = AlgorandClient.fromClients({ algod: algodClient })
  algorand.setSigner(sender, signer)
  const factory = algorand.client.getTypedAppFactory(AlgoSafeFactory, { defaultSender: sender })

  const validatorAppId = await resolveValidatorAppId(algodClient, {
    appId: params.validatorAppId,
  })
  const { appClient } = await factory.send.create.createApplication({
    args: { name: params.name ?? config.name, validatorAppId },
    suppressLog: true,
  })

  await algorand.send.payment({
    sender,
    receiver: appClient.appAddress,
    amount: microAlgo(params.fundMicroAlgo ?? 2_000_000n),
    suppressLog: true,
  })

  for (const group of config.groups) {
    await appClient.send.bootstrapGroup({
      args: {
        seed: group.seed,
        members: group.members.map((member) => [member.addr, member.accountType, member.label] as const),
        ensureBudgetValue: 0n,
      },
      populateAppCallResources: true,
      suppressLog: true,
    })
  }

  for (const record of config.rekeyedAddresses) {
    await appClient.send.bootstrapRekeyedAddress({
      args: { addr: record.address, label: record.label },
      populateAppCallResources: true,
      suppressLog: true,
    })
  }

  await appClient.send.finalizeBootstrap({ args: {}, suppressLog: true })

  return { appId: appClient.appId, appAddress: appClient.appAddress.toString() }
}

/**
 * Build the transaction-group payload that migrates custody to a successor
 * safe: one rekey per registered external address, then the old safe's own
 * application account last. Submit it via `proposeTransactionGroup` on the
 * old safe; the executing group needs ACT_REKEY, PRIV_GROUP, and its M-of-N
 * threshold, and after execution the old safe can no longer move funds.
 *
 * Anything still rekeyed to the old safe at that point is stranded. Prefer
 * `planMigrationRekey`, which checks live auth addresses and splits long lists
 * into batches that a single `executeProposal` call can actually reference.
 */
export function buildMigrationRekeyPayload(rekeyedAddresses: string[], newSafeAddress: string): SafeTxnTuple[] {
  if (rekeyedAddresses.length > 15) {
    throw new Error('A migration rekey group supports at most 15 external addresses (16 transactions incl. the safe itself).')
  }
  const txns = rekeyedAddresses.map((address) => {
    // A zero-address sender means "rekey the safe itself" — a zero registry
    // entry here would self-rekey the safe before the group's final entry and
    // fail the whole migration group (2026-07-12 Fable-5 audit, L-02).
    if (address === ZERO_ADDR) {
      throw new Error('Rekeyed-address list must not contain the zero address.')
    }
    return createRekeySafeTxn({ sender: address, rekeyTo: newSafeAddress, note: 'algo-safe migration' })
  })
  txns.push(createRekeySafeTxn({ sender: ZERO_ADDR, rekeyTo: newSafeAddress, note: 'algo-safe migration' }))
  return toSafeTxnGroup(txns)
}

/**
 * External addresses one migration proposal can carry. The contract accepts a
 * 16-transaction group, but `executeProposal` is one app call with eight
 * resource references: the proposal, group and payload boxes and the validator
 * app take four, which leaves four for accounts.
 */
export const MAX_MIGRATION_ADDRESSES_PER_PROPOSAL = 4

export type MigrationRekeyPlan = {
  /** Payload for the next migration proposal on the old safe. */
  payload: SafeTxnTuple[]
  /** External addresses moved by `payload`. */
  addresses: string[]
  /** External addresses left for later proposals. */
  remaining: string[]
  /** True when `payload` also moves the old safe itself, which completes the migration. */
  isFinal: boolean
  /** Registered addresses already moved to the new safe. */
  moved: string[]
  /** Registered addresses that were never rekeyed, or were released. They are skipped. */
  notControlled: string[]
  /**
   * Registered addresses rekeyed to something other than the old or the new safe,
   * for example to a second clone. Finishing the migration would split custody.
   */
  heldElsewhere: string[]
  /**
   * Addresses this migration hands over that the new safe's registry lacks, for
   * example because they were registered after the clone was deployed. The upgrade
   * after this one would strand them, so register them on the new safe.
   */
  missingOnNewSafe: string[]
}

/**
 * Plan the next migration proposal. External addresses are moved in batches and
 * the old safe itself only in the last one, because it cannot sign for anything
 * after that. Execute each proposal, then call this again until `isFinal`.
 *
 * Addresses already moved to the new safe are skipped, so repeating a call is
 * safe. Addresses the old safe does not control are reported in `notControlled`
 * or `heldElsewhere`: the AVM would reject them and fail the whole proposal.
 */
export async function planMigrationRekey(
  algodClient: algosdk.Algodv2,
  params: { appId: bigint | number; newSafeAppId: bigint | number },
): Promise<MigrationRekeyPlan> {
  const { appId, newSafeAppId } = params
  const newSafeAddress = algosdk.getApplicationAddress(BigInt(newSafeAppId)).toString()
  const oldSafeAddress = algosdk.getApplicationAddress(BigInt(appId)).toString()
  if (newSafeAddress === oldSafeAddress) {
    throw new Error('The new safe must be different from the safe being migrated.')
  }

  if ((await readAuthAddress(algodClient, oldSafeAddress)) !== oldSafeAddress) {
    throw new Error('This safe no longer controls its own account; it has already been migrated.')
  }

  const [oldRegistry, newRegistry] = await Promise.all([
    listRekeyedAddresses(algodClient, appId),
    listRekeyedAddresses(algodClient, newSafeAppId),
  ])
  const registered = oldRegistry.map((record) => record.address).filter((address) => address !== oldSafeAddress)
  const authAddresses = await Promise.all(registered.map((address) => readAuthAddress(algodClient, address)))

  const movable = registered.filter((_address, index) => authAddresses[index] === oldSafeAddress)
  const moved = registered.filter((_address, index) => authAddresses[index] === newSafeAddress)
  const notControlled = registered.filter((address, index) => authAddresses[index] === address)
  const heldElsewhere = registered.filter(
    (address, index) => ![address, oldSafeAddress, newSafeAddress].includes(authAddresses[index]),
  )

  const addresses = movable.slice(0, MAX_MIGRATION_ADDRESSES_PER_PROPOSAL)
  const remaining = movable.slice(MAX_MIGRATION_ADDRESSES_PER_PROPOSAL)
  const isFinal = remaining.length === 0
  const fullPayload = buildMigrationRekeyPayload(addresses, newSafeAddress)
  // buildMigrationRekeyPayload puts the safe itself last; hold it back until the final batch.
  const payload = isFinal ? fullPayload : fullPayload.slice(0, -1)

  const knownToNewSafe = new Set(newRegistry.map((record) => record.address))
  const missingOnNewSafe = [...moved, ...movable, oldSafeAddress].filter((address) => !knownToNewSafe.has(address))

  return { payload, addresses, remaining, isFinal, moved, notControlled, heldElsewhere, missingOnNewSafe }
}

/** The address that signs for an account: its auth address, or the account itself. */
async function readAuthAddress(algodClient: algosdk.Algodv2, address: string): Promise<string> {
  const account = await algodClient.accountInformation(address).exclude('all').do()
  return account.authAddr?.toString() ?? address
}

export type SafeMigrationState = {
  /** The address controlling the safe's own account: the safe itself, or its successor once migrated. */
  custodian: string
  /**
   * Registered addresses now rekeyed to another account, so a migration has started.
   * Addresses still held by a registered predecessor are left out: a fresh clone
   * has yet to receive those.
   */
  movedAddresses: string[]
}

/**
 * Read from the chain whether a migration has started or finished. Check this
 * before deploying a clone: a second one would split custody between two safes.
 */
export async function readSafeMigrationState(
  algodClient: algosdk.Algodv2,
  appId: bigint | number,
): Promise<SafeMigrationState> {
  const safeAddress = algosdk.getApplicationAddress(BigInt(appId)).toString()
  const registered = (await listRekeyedAddresses(algodClient, appId)).map((record) => record.address)
  const [custodian, ...authAddresses] = await Promise.all(
    [safeAddress, ...registered].map((address) => readAuthAddress(algodClient, address)),
  )
  const movedAddresses = registered.filter(
    (address, index) => address !== safeAddress && ![safeAddress, ...registered].includes(authAddresses[index]),
  )
  return { custodian, movedAddresses }
}

export type MigrationTargetProblem =
  | 'not-a-safe'
  | 'outdated'
  | 'not-finalized'
  | 'already-migrated'
  | 'groups-differ'
  | 'guards-differ'

/** Everything that decides who can do what, in a form that can be compared. */
function describeGroups({ groups }: SafeCloneConfig): string {
  return JSON.stringify(groups.map(({ seed, members }) => [...Object.values(seed).map(String), ...members.map((member) => member.addr)]))
}

export type ClonedSafeComparison = {
  /** Every cloned group with its ID on both safes. The IDs differ after a disabled or dissolved group. */
  groups: { name: string; sourceGroupId: bigint; newGroupId: bigint }[]
  /**
   * Names of the source's groups that have no counterpart on the new safe, for example because
   * they were dissolved there, or that share their name, so that the counterpart is uncertain.
   */
  unmatchedGroups: string[]
  /**
   * Allowances the new safe has no guard for. Until an admin sets them, those
   * custodians cannot move the asset. A guard that exists with a lower amount is
   * left out: it may simply have been used. So is one that an executed proposal set
   * on the new safe and that was removed again, unless that proposal was pruned.
   * `openProposal` is a pending proposal on the new safe for the same guard, which
   * may set another amount. Do not add a second one: it would refill the guard.
   */
  missingGuards: (SafeGuardCloneRecord & { openProposal?: { id: bigint; amount: bigint } })[]
}

/**
 * List what an upgrade could not carry over: changed group IDs, which agents and
 * protocols have to be told about, and missing custodian guards. Groups are
 * matched by name and type, so most changes made on the new safe since the upgrade
 * do not matter. This is not a security check; see `checkMigrationTarget`.
 *
 * Copy a guard only after the migration. Until then the custodian can still use
 * its allowance on the source safe, and a copy made earlier would give it back.
 */
export async function compareClonedSafe(
  algodClient: algosdk.Algodv2,
  params: { appId: bigint | number; newSafeAppId: bigint | number },
): Promise<ClonedSafeComparison> {
  const newRef = safeRef(params.newSafeAppId)
  const newClient = await buildAlgoSafeAppClient(algodClient, newRef)
  const [source, { nextGroupId }, newGuards] = await Promise.all([
    fetchSafeCloneConfig(algodClient, safeRef(params.appId)),
    readSafeConfig(newClient),
    listAssetGuards(algodClient, newRef.appId),
  ])
  const newGroups = (
    await Promise.all(
      Array.from({ length: Number(nextGroupId - 1n) }, async (_value, index) => {
        const id = BigInt(index + 1)
        const group = await readSignerGroup(newClient, id)
        return group && { id, name: String(group.name), groupType: BigInt(group.groupType ?? 0n) }
      }),
    )
  ).filter((group) => group !== undefined)

  // A guard offered for the wrong custodian would give its funds away, so never guess between namesakes.
  const newIds = source.groups.map(({ seed }) => {
    const isNamesake = (group: { name: string; groupType: bigint }) => group.name === seed.name && group.groupType === seed.groupType
    const candidates = newGroups.filter(isNamesake)
    const isUnique = candidates.length === 1 && source.groups.filter((group) => isNamesake(group.seed)).length === 1
    return isUnique ? candidates[0].id : undefined
  })

  const missing = source.guards.flatMap((guard) => {
    const newGroupId = newIds[Number(guard.newGroupId) - 1]
    if (newGroupId === undefined) return []
    const exists = newGuards.some((entry) => entry.custodianGroupId === newGroupId && entry.assetId === guard.assetId)
    return exists ? [] : [{ ...guard, newGroupId }]
  })
  const proposals = missing.length > 0 ? await listGuardProposals(algodClient, newClient, newRef.appId) : []
  return {
    groups: source.groups.flatMap(({ seed, sourceGroupId }, index) => {
      const newGroupId = newIds[index]
      return newGroupId === undefined ? [] : [{ name: seed.name, sourceGroupId, newGroupId }]
    }),
    unmatchedGroups: source.groups.filter((_group, index) => newIds[index] === undefined).map(({ seed }) => seed.name),
    missingGuards: missing.flatMap((guard) => {
      const own = proposals.filter((entry) => entry.groupId === guard.newGroupId && entry.assetId === guard.assetId)
      if (own.some((entry) => entry.executed)) return []
      return [{ ...guard, ...(own[0] && { openProposal: { id: own[0].proposalId, amount: own[0].amount } }) }]
    }),
  }
}

/** `ADM_SET_GUARD` proposals that were executed or still can be. */
async function listGuardProposals(
  algodClient: algosdk.Algodv2,
  client: Awaited<ReturnType<typeof buildAlgoSafeAppClient>>,
  appId: bigint,
): Promise<{ proposalId: bigint; groupId: bigint; assetId: bigint; amount: bigint; executed: boolean }[]> {
  const [names, { lastRound }] = await Promise.all([listBoxNames(algodClient, appId), algodClient.status().do()])
  const proposalIds = names
    .filter((name) => name.length === 10 && name[0] === ADMIN_PAYLOAD_BOX_PREFIX[0] && name[1] === ADMIN_PAYLOAD_BOX_PREFIX[1])
    .map((name) => readUint64BigEndian(name.slice(2)))
  const found = await Promise.all(
    proposalIds.map(async (proposalId) => {
      const change = await client.state.box.adminPayloads.value(proposalId)
      if (!change || change.changeType !== ADM_SET_GUARD) return []
      const proposal = await readProposal(client, proposalId)
      if (!proposal) return []
      const { targetGroupId: groupId, limitAssetId: assetId, guardAmount: amount } = change
      if (proposal.status === STATUS_EXECUTED) return [{ proposalId, groupId, assetId, amount, executed: true }]
      if (proposal.status > STATUS_READY || proposal.expiryRound < lastRound) return []
      // Removing a member or disabling the group strands its proposals for good.
      const group = await readSignerGroup(client, proposal.groupId)
      if (group?.membershipEpoch !== proposal.epochAtCreation) return []
      return [{ proposalId, groupId, assetId, amount, executed: false }]
    }),
  )
  return found.flat()
}

/**
 * Check that a safe can take over from another one. It must run a known contract
 * version no older than the source, have finished seeding, still control its own
 * account, and give nobody more authority: the same active signer groups in the
 * same order, and no custodian guard above the source's. Migration hands over
 * full custody, so run this before proposing it. A safe that is still being
 * seeded could be given any signers by its creator.
 */
export async function checkMigrationTarget(
  algodClient: algosdk.Algodv2,
  params: { appId: bigint | number; newSafeAppId: bigint | number },
): Promise<MigrationTargetProblem | undefined> {
  const newVersion = await getAlgoSafeContractVersion(algodClient, BigInt(params.newSafeAppId)).catch((error: unknown) => {
    if (String(error).includes('404')) return 'latest'
    throw error
  })
  // An unrecognised program is reported as 'latest', never by its hash.
  if (newVersion === 'latest') return 'not-a-safe'
  const oldVersion = await getAlgoSafeContractVersion(algodClient, BigInt(params.appId))
  // Versions outside the modern list have no order among themselves, so none of them is accepted.
  if (!MODERN_ABI_CONTRACT_HASHES.includes(newVersion) || isOlderContractVersion(newVersion, oldVersion)) {
    return 'outdated'
  }

  const oldRef = safeRef(params.appId)
  const newRef = safeRef(params.newSafeAppId)
  const newConfig = await readSafeConfig(await buildAlgoSafeAppClient(algodClient, newRef))
  if (!newConfig.bootstrapped) return 'not-finalized'
  if ((await readAuthAddress(algodClient, newRef.address)) !== newRef.address) return 'already-migrated'

  const [oldClone, newClone, newGuards] = await Promise.all([
    fetchSafeCloneConfig(algodClient, oldRef),
    fetchSafeCloneConfig(algodClient, newRef),
    listAssetGuards(algodClient, newRef.appId),
  ])
  if (describeGroups(oldClone) !== describeGroups(newClone)) return 'groups-differ'

  const exceedsSource = newGuards.some((guard) => {
    const source = oldClone.guards.find(
      (entry) =>
        newClone.groups[Number(entry.newGroupId) - 1].sourceGroupId === guard.custodianGroupId &&
        entry.assetId === guard.assetId,
    )
    return !source || guard.lockedAmount > source.lockedAmount
  })
  return exceedsSource ? 'guards-differ' : undefined
}

/**
 * Find accounts that are rekeyed to a safe but missing from its registry. A
 * migration would strand them. Needs an indexer, as algod cannot search by auth
 * address. Anyone can rekey an account to a safe, so treat the result as
 * something to review, not as addresses to register automatically.
 */
export async function findUnregisteredRekeyedAddresses(
  algodClient: algosdk.Algodv2,
  indexerClient: algosdk.Indexer,
  appId: bigint | number,
): Promise<string[]> {
  const safeAddress = algosdk.getApplicationAddress(BigInt(appId)).toString()
  const known = new Set((await listRekeyedAddresses(algodClient, appId)).map((record) => record.address))
  known.add(safeAddress)

  const found: string[] = []
  let nextToken: string | undefined
  do {
    let query = indexerClient.searchAccounts().authAddr(safeAddress).exclude('all').limit(100)
    if (nextToken) query = query.nextToken(nextToken)
    const page = await query.do()
    for (const account of page.accounts) {
      const address = account.address.toString()
      if (!known.has(address)) found.push(address)
    }
    // Some indexers return a next token even for the last, empty page.
    nextToken = page.accounts.length > 0 ? page.nextToken : undefined
  } while (nextToken)

  return found
}
