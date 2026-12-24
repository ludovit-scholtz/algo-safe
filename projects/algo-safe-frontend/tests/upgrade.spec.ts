import { AlgorandClient, microAlgo } from '@algorandfoundation/algokit-utils'
import { expect, test } from '@playwright/test'
import { ACT_ALL, ACT_PAY, ADM_SET_ACTIVE, ADM_SET_GUARD, AlgoSafeFactory, deployValidator, fetchAlgoSafeSignerGroupDetail, getClient, GT_CUSTODIAN, GT_STANDARD, PRIV_ALL } from 'algo-safe'
import algosdk from 'algosdk'
import { adminChangeArgs } from '../src/services/adminChange'
import { approveLiveProposal, executeLiveProposal, fetchLiveProposal } from '../src/services/algoSafeProposals'
import { fetchCooldownEndRound, fetchSafeRekeyedAddresses, fetchUpgradeGaps, proposeMigrationRekey, proposeRekeyedAddressChange, upgradeSafeToLatest } from '../src/services/algoSafeMigration'
import type { Safe } from '../src/services/types'

// Full safe-upgrade e2e against AlgoKit LocalNet (`algokit localnet start`):
//   1. Deploy an "old" safe governed by a 2-of-2 admin group (two addresses).
//   2. Upgrade it through the frontend's own migration service: deploy a fresh
//      safe on the latest contract and clone the configuration onto it.
//   3. Propose the migration rekey on the old safe (admin 1), approve it with
//      admin 2 to meet the 2-of-2 threshold, and execute it.
//   4. Assert the old safe's account is now rekeyed to the new safe, and that
//      both admins are configured (2-of-2) in the newly deployed safe — first
//      on-chain, then rendered in the UI.
//
// The vite dev server (auto-started by playwright.config.ts) reads `.env`,
// which targets LocalNet, so the UI talks to the same chain as this test.

const ALGOD_SERVER = 'http://localhost'
const ALGOD_PORT = 4001
const TOKEN = 'a'.repeat(64)

const algodClient = new algosdk.Algodv2(TOKEN, ALGOD_SERVER, ALGOD_PORT)

/** Opens the proposal and approves what it shows, as the proposal page does. */
const approve = async (context: Parameters<typeof approveLiveProposal>[0], proposalId: string) =>
  approveLiveProposal(context, await fetchLiveProposal(context, proposalId))

const execute = async (context: Parameters<typeof executeLiveProposal>[0], proposalId: string) =>
  executeLiveProposal(context, await fetchLiveProposal(context, proposalId))

async function localnetAvailable() {
  try {
    await algodClient.status().do()
    return true
  } catch {
    return false
  }
}

test.describe('Safe upgrade (LocalNet)', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)

  test('clones a 2-of-2 admin safe to a new deployment and rekeys custody over', async ({ page }) => {
    test.skip(!(await localnetAvailable()), 'AlgoKit LocalNet is not running (algokit localnet start)')

    const algorand = AlgorandClient.fromConfig({
      algodConfig: { server: ALGOD_SERVER, port: ALGOD_PORT, token: TOKEN },
      kmdConfig: { server: ALGOD_SERVER, port: 4002, token: TOKEN },
    })

    // --- Setup: two funded admin accounts and the "old" safe (2-of-2). -----
    const dispenser = await algorand.account.localNetDispenser()
    const adminOne = algosdk.generateAccount()
    const adminTwo = algosdk.generateAccount()
    for (const admin of [adminOne, adminTwo]) {
      await algorand.send.payment({
        sender: dispenser.addr,
        receiver: admin.addr,
        amount: microAlgo(20_000_000n),
        suppressLog: true,
      })
    }
    algorand.setSigner(adminOne.addr, algosdk.makeBasicAccountTransactionSigner(adminOne))
    algorand.setSigner(adminTwo.addr, algosdk.makeBasicAccountTransactionSigner(adminTwo))

    // Since v3.0.0 the safe pins the validator library app at creation.
    const validatorAppId = await deployValidator({
      algodClient,
      sender: adminOne.addr.toString(),
      signer: algosdk.makeBasicAccountTransactionSigner(adminOne),
    })
    const factory = algorand.client.getTypedAppFactory(AlgoSafeFactory, { defaultSender: adminOne.addr })
    const { appClient: oldSafeClient } = await factory.send.create.createApplication({
      args: { name: 'Upgrade Test Safe', validatorAppId },
      suppressLog: true,
    })
    await algorand.send.payment({
      sender: adminOne.addr,
      receiver: oldSafeClient.appAddress.toString(),
      amount: microAlgo(3_000_000n),
      suppressLog: true,
    })
    await oldSafeClient.send.bootstrapGroup({
      args: {
        seed: {
          name: 'Admins',
          threshold: 2n,
          adminPrivileges: PRIV_ALL,
          allowedActions: ACT_ALL,
          limitAssetId: 0n,
          dailyLimit: 0n,
          monthlyLimit: 0n,
          cooldownRounds: 40n,
          groupType: GT_STANDARD,
        },
        members: [
          [adminOne.addr.toString(), 1n, 'admin one'],
          [adminTwo.addr.toString(), 1n, 'admin two'],
        ],
        ensureBudgetValue: 0n,
      },
      populateAppCallResources: true,
      suppressLog: true,
    })

    // Group 2 gets disabled below, so custodian group 3 becomes group 2 on the new safe.
    for (const name of ['Retired', 'Protocol']) {
      await oldSafeClient.send.bootstrapGroup({
        args: {
          seed: {
            name,
            threshold: 1n,
            adminPrivileges: 0n,
            allowedActions: ACT_PAY,
            limitAssetId: 0n,
            dailyLimit: 0n,
            monthlyLimit: 0n,
            cooldownRounds: 0n,
            groupType: GT_CUSTODIAN,
          },
          members: [[adminOne.addr.toString(), 1n, 'custodian']],
          ensureBudgetValue: 0n,
        },
        populateAppCallResources: true,
        suppressLog: true,
      })
    }

    // Four external addresses: with the safe itself, the largest batch one execution can carry.
    const externals = Array.from({ length: 4 }, () => algosdk.generateAccount())
    for (const external of externals) {
      const address = external.addr.toString()
      algorand.setSigner(address, algosdk.makeBasicAccountTransactionSigner(external))
      await algorand.send.payment({ sender: dispenser.addr, receiver: address, amount: microAlgo(200_000n), suppressLog: true })
      await algorand.send.payment({
        sender: address,
        receiver: address,
        amount: microAlgo(0n),
        rekeyTo: oldSafeClient.appAddress.toString(),
        suppressLog: true,
      })
      await oldSafeClient.send.bootstrapRekeyedAddress({ args: { addr: address, label: 'external' }, suppressLog: true })
    }
    await oldSafeClient.send.finalizeBootstrap({ args: {}, suppressLog: true })

    const oldSafe: Safe = {
      name: 'Upgrade Test Safe',
      appId: Number(oldSafeClient.appId),
      address: oldSafeClient.appAddress.toString(),
      network: 'localnet',
    }

    const adminOneContext = {
      algodClient,
      safe: oldSafe,
      activeAddress: adminOne.addr.toString(),
      transactionSigner: algosdk.makeBasicAccountTransactionSigner(adminOne),
    }
    const adminTwoContext = {
      algodClient,
      safe: oldSafe,
      activeAddress: adminTwo.addr.toString(),
      transactionSigner: algosdk.makeBasicAccountTransactionSigner(adminTwo),
    }

    // --- Registry: add and remove an entry through the frontend service. ---
    const external = algosdk.generateAccount().addr.toString()
    for (const action of ['add', 'remove'] as const) {
      const change = await proposeRekeyedAddressChange(adminOneContext, { adminGroupId: 1n, action, address: external, label: 'ops' })
      await approve(adminTwoContext, change.proposalId)
      await execute(adminOneContext, change.proposalId)
      const registered = (await fetchSafeRekeyedAddresses(adminOneContext)).map((record) => record.address)
      expect(registered.includes(external)).toBe(action === 'add')
    }

    // --- What the upgrade cannot carry over: group IDs and guards (L-04). ---
    for (const change of [
      { changeType: ADM_SET_ACTIVE, targetGroupId: 2n, activeFlag: 0n },
      { changeType: ADM_SET_GUARD, targetGroupId: 3n, limitAssetId: 0n, guardAmount: 5_000n },
    ]) {
      const { lastRound } = await algodClient.status().do()
      const proposal = await oldSafeClient.send.proposeAdminChange({
        args: adminChangeArgs(1n, change, lastRound + 1000n),
        populateAppCallResources: true,
        suppressLog: true,
      })
      await approve(adminTwoContext, proposal.return!.toString())
      await execute(adminOneContext, proposal.return!.toString())
    }
    const expectedGaps = {
      renumbered: [{ name: 'Protocol', oldId: 3n, newId: 2n }],
      guards: [{ groupName: 'Protocol', groupId: 3n, assetId: 0n, symbol: 'ALGO', amount: '0.005' }],
    }
    expect(await fetchUpgradeGaps(adminOneContext)).toEqual(expectedGaps)

    // --- Step 1: deploy + clone via the frontend migration service. --------
    const upgrade = await upgradeSafeToLatest(adminOneContext)
    expect(upgrade.config.groups).toHaveLength(2)
    expect(upgrade.config.groups[0].seed.threshold).toBe(2n)
    expect(upgrade.config.groups[0].members).toHaveLength(2)

    expect(await fetchUpgradeGaps(adminOneContext, upgrade.appId)).toEqual(expectedGaps)
    const custodian = await fetchAlgoSafeSignerGroupDetail(algodClient, { appId: upgrade.appId, address: upgrade.appAddress }, '2')
    expect(custodian!.group).toMatchObject({ name: 'Protocol', guardCount: 0 })

    // --- Step 2: migration rekey — proposed by admin 1, approved by admin 2,
    // then executed once the 2-of-2 threshold is met. ------------------------
    const { proposalId } = await proposeMigrationRekey(adminOneContext, {
      groupId: 1n,
      newSafeAppId: upgrade.appId,
    })
    expect(proposalId).not.toBe('')

    // Not executable yet: only the proposer's auto-approval (1 of 2).
    await expect(execute(adminOneContext, proposalId)).rejects.toThrow()

    await approve(adminTwoContext, proposalId)
    const executed = await execute(adminOneContext, proposalId)
    expect(executed.proposal.status).toBe('executed')

    for (const external of externals) {
      const account = await algodClient.accountInformation(external.addr.toString()).do()
      expect(account.authAddr?.toString()).toBe(upgrade.appAddress)
    }

    // --- On-chain assertions. ----------------------------------------------
    const oldSafeAccount = await algodClient.accountInformation(oldSafe.address).do()
    expect(oldSafeAccount.authAddr?.toString()).toBe(upgrade.appAddress)

    const newGroupDetail = await fetchAlgoSafeSignerGroupDetail(
      algodClient,
      { appId: upgrade.appId, address: upgrade.appAddress },
      '1',
    )
    expect(newGroupDetail).not.toBeNull()
    expect(newGroupDetail!.group.threshold).toBe(2)
    expect(newGroupDetail!.group.memberCount).toBe(2)
    const newMemberAddresses = newGroupDetail!.members.map((member) => member.address).sort()
    expect(newMemberAddresses).toEqual([adminOne.addr.toString(), adminTwo.addr.toString()].sort())

    // --- Second upgrade: the original treasury address must follow (M-01). ---
    const secondSafe: Safe = { ...oldSafe, appId: Number(upgrade.appId), address: upgrade.appAddress }
    const secondContext = (admin: algosdk.Account) => ({
      algodClient,
      safe: secondSafe,
      activeAddress: admin.addr.toString(),
      transactionSigner: algosdk.makeBasicAccountTransactionSigner(admin),
    })
    // Once the new safe's admins set the guard, it is no longer listed.
    const { lastRound } = await algodClient.status().do()
    const newSafeClient = algorand.client.getTypedAppClientById(getClient('latest'), { appId: upgrade.appId, defaultSender: adminOne.addr })
    const guardProposal = await newSafeClient.send.proposeAdminChange({
      args: adminChangeArgs(1n, { changeType: ADM_SET_GUARD, targetGroupId: 2n, limitAssetId: 0n, guardAmount: 1_000n }, lastRound + 1000n),
      populateAppCallResources: true,
      suppressLog: true,
    })
    await approve(secondContext(adminTwo), guardProposal.return!.toString())
    await execute(secondContext(adminOne), guardProposal.return!.toString())
    expect(await fetchUpgradeGaps(adminOneContext, upgrade.appId)).toEqual({ ...expectedGaps, guards: [] })

    const secondUpgrade = await upgradeSafeToLatest(secondContext(adminOne))
    // Five addresses besides the second safe itself, so this takes two proposals.
    for (const isFinal of [false, true]) {
      const migration = await proposeMigrationRekey(secondContext(adminOne), { groupId: 1n, newSafeAppId: secondUpgrade.appId, expiryRounds: 15n })
      expect(migration.isFinal).toBe(isFinal)
      await approve(secondContext(adminTwo), migration.proposalId)
      // The second batch waits for the group's cooldown and must still be valid afterwards.
      const cooldownEnd = await fetchCooldownEndRound(secondContext(adminOne), 1n)
      expect(cooldownEnd > 0n).toBe(isFinal)
      while ((await algodClient.status().do()).lastRound + 1n < cooldownEnd) {
        await algorand.send.payment({ sender: dispenser.addr, receiver: dispenser.addr, amount: microAlgo(0n), note: `${Math.random()}`, suppressLog: true })
      }
      await execute(secondContext(adminOne), migration.proposalId)
    }
    for (const address of [oldSafe.address, secondSafe.address, ...externals.map((external) => external.addr.toString())]) {
      const account = await algodClient.accountInformation(address).do()
      expect(account.authAddr?.toString()).toBe(secondUpgrade.appAddress)
    }

    // --- UI assertion: the new safe's admin group shows both admins. --------
    const registryEntry = {
      safeId: `localnet-${upgrade.appId.toString()}`,
      name: 'Upgrade Test Safe',
      appId: Number(upgrade.appId),
      address: upgrade.appAddress,
      network: 'localnet',
      creatorAddress: adminOne.addr.toString(),
    }
    await page.addInitScript((entry) => {
      window.localStorage.setItem('algo-safe.registry', JSON.stringify([entry]))
    }, registryEntry)

    await page.goto(`/safe/${registryEntry.safeId}/signer-groups/1/edit`)
    await expect(page.getByText('admin one')).toBeVisible({ timeout: 30000 })
    await expect(page.getByText('admin two')).toBeVisible({ timeout: 30000 })
    await expect(page.locator(`[title="${adminOne.addr.toString()}"]`).first()).toBeVisible()
    await expect(page.locator(`[title="${adminTwo.addr.toString()}"]`).first()).toBeVisible()
    await expect(page.getByText('2 members')).toBeVisible()

    // --- UI assertion: the upgrade page lists the first safe as rekeyed. ----
    await page.goto(`/safe/${registryEntry.safeId}/upgrade`)
    await expect(page.getByTestId('rekeyed-address-list').locator(`[title="${oldSafe.address}"]`).first()).toBeVisible({ timeout: 30000 })
  })
})
