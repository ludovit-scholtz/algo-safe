import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNetwork, useWallet } from '@txnlab/use-wallet-react'
import type { SafeGuardCloneRecord } from 'algo-safe'
import algosdk from 'algosdk'
import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import { AddressDisplay } from '../components/AddressDisplay'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { FormField, inputCls } from '../components/ui/FormField'
import { Icon } from '../components/ui/Icon'
import { useSafe, useSignerGroups } from '../hooks'
import {
  clearUpgradeTarget,
  getSafeRegistryEntryByAppId,
  getUpgradeTarget,
  normalizeNetworkId,
  saveUpgradeTarget,
  upsertSafeRegistryEntry,
} from '../lib/safeRegistry'
import { useSafeId } from '../lib/SafeContext'
import {
  assertMigrationTarget,
  fetchCloneComparison,
  fetchCooldownEndRound,
  fetchMigrationPlan,
  fetchMigrationState,
  fetchSafeRekeyedAddresses,
  fetchUnregisteredRekeyedAddresses,
  getSafeUpgradeStatus,
  proposeGuardCopy,
  proposeMigrationRekey,
  proposeRekeyedAddressChange,
  upgradeSafeToLatest,
} from '../services/algoSafeMigration'
import { getIndexerConfigForNetwork } from '../utils/network/getAlgoClientConfigs'

const guardKey = (guard: SafeGuardCloneRecord) => `${guard.newGroupId}-${guard.assetId}`

function AddressWarning({ message, addresses, testId }: { message: string; addresses: string[]; testId: string }) {
  return (
    <div className="mt-3 rounded-sm border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-on-surface" data-test-id={testId}>
      <p>{message}</p>
      <ul className="mt-1 space-y-1">
        {addresses.map((address) => (
          <li key={address}>
            <AddressDisplay address={address} textClassName="text-xs text-on-surface-variant" />
          </li>
        ))}
      </ul>
    </div>
  )
}

export function SafeUpgradePage() {
  const { t } = useTranslation('upgrade')
  const safeId = useSafeId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: safe } = useSafe(safeId)
  const { data: signerGroups } = useSignerGroups()
  const { activeAddress, algodClient, transactionSigner, isReady } = useWallet()
  const { activeNetwork } = useNetwork()

  const [selectedAdminGroupId, setSelectedAdminGroupId] = useState('')
  const [newAddress, setNewAddress] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [existingAppId, setExistingAppId] = useState('')
  const [, setTargetRevision] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  // Read per safe on every render: the page stays mounted when switching safes, and a stale
  // target would propose rekeying one safe to another safe's successor.
  const savedTarget = getUpgradeTarget(safeId)

  const context = { algodClient, safe: safe!, activeAddress, transactionSigner }
  const walletReady = Boolean(isReady && activeAddress && transactionSigner)
  const adminGroups = (signerGroups ?? []).filter((group) => group.isAdminGroup && group.active)
  const adminGroupId = (adminGroups.find((group) => group.id === selectedAdminGroupId) ?? adminGroups[0])?.id ?? '1'

  const { data: versionStatus } = useQuery({
    queryKey: ['safe-version', safeId, safe?.appId],
    enabled: Boolean(safe),
    queryFn: () => getSafeUpgradeStatus(context),
  })
  const { data: rekeyedAddresses, refetch: refetchRekeyed } = useQuery({
    queryKey: ['rekeyed-addresses', safeId, safe?.appId],
    enabled: Boolean(safe),
    queryFn: () => fetchSafeRekeyedAddresses(context),
  })

  const { data: unregistered, isError: unregisteredFailed } = useQuery({
    queryKey: ['unregistered-rekeyed-addresses', safeId, safe?.appId],
    enabled: Boolean(safe),
    retry: 1,
    queryFn: async () => {
      const config = getIndexerConfigForNetwork(safe!.network)
      const indexer = config && new algosdk.Indexer(String(config.token), config.server, config.port)
      return (await fetchUnregisteredRekeyedAddresses(context, indexer)) ?? null
    },
  })
  const {
    data: migrationState,
    isError: stateFailed,
    refetch: refetchState,
  } = useQuery({
    queryKey: ['migration-state', safeId, safe?.appId],
    enabled: Boolean(safe),
    queryFn: () => fetchMigrationState(context),
  })
  const isMigrated = Boolean(safe && migrationState && migrationState.custodian !== safe.address)
  // The browser may have saved another clone than the one that took over.
  const upgradeTarget = isMigrated && savedTarget?.address !== migrationState!.custodian ? null : savedTarget
  const {
    data: migrationPlan,
    isError: planFailed,
    refetch: refetchPlan,
  } = useQuery({
    queryKey: ['migration-plan', safeId, safe?.appId, upgradeTarget?.appId],
    enabled: Boolean(safe && upgradeTarget && migrationState && !isMigrated),
    retry: false,
    queryFn: () => fetchMigrationPlan(context, BigInt(upgradeTarget!.appId)),
  })
  const { data: cooldownEnd } = useQuery({
    queryKey: ['migration-cooldown', safeId, safe?.appId, adminGroupId],
    enabled: Boolean(migrationPlan),
    queryFn: async () => {
      const [{ lastRound }, end] = await Promise.all([algodClient.status().do(), fetchCooldownEndRound(context, BigInt(adminGroupId))])
      return end > lastRound ? end.toString() : null
    },
  })

  // Also after the migration: until an admin copies them, custodians cannot move those assets.
  const {
    data: comparison,
    isError: comparisonFailed,
    refetch: refetchComparison,
  } = useQuery({
    queryKey: ['clone-comparison', safeId, safe?.appId, upgradeTarget?.appId],
    enabled: Boolean(safe && upgradeTarget),
    queryFn: () => fetchCloneComparison(context, BigInt(upgradeTarget!.appId)),
  })
  const renumbered = comparison?.groups.filter((group) => group.sourceGroupId !== group.newGroupId) ?? []

  // Never offer a second clone once anything has moved: custody would be split. This relies on
  // the chain only, as this browser may not know about a clone deployed elsewhere.
  const canDeploy = Boolean(migrationState) && !isMigrated && migrationState?.movedAddresses.length === 0

  function reportError(error: unknown, fallback: string) {
    setErrorMessage(error instanceof Error && error.message.trim() ? error.message : fallback)
  }

  async function handleRegistryChange(action: 'add' | 'remove', address: string, label?: string) {
    setErrorMessage(null)
    if (!safe || !walletReady) {
      setErrorMessage(t('errors.connectAdmin'))
      return
    }
    if (!algosdk.isValidAddress(address.trim())) {
      setErrorMessage(t('errors.invalidAddress'))
      return
    }

    try {
      setBusy(action === 'add' ? 'registry-add' : `registry-remove-${address}`)
      const { proposalId, txId } = await proposeRekeyedAddressChange(context, {
        adminGroupId: BigInt(adminGroupId),
        action,
        address,
        label,
      })
      setNewAddress('')
      setNewLabel('')
      await queryClient.invalidateQueries({ queryKey: ['proposals', safeId] })
      navigate(`/safe/${safeId}/proposals/${proposalId}`, { state: { txId } })
    } catch (error) {
      reportError(error, t('errors.registryProposalFailed'))
    } finally {
      setBusy(null)
    }
  }

  async function handleDeployUpgrade() {
    setErrorMessage(null)
    if (!safe || !walletReady) {
      setErrorMessage(t('errors.connectDeploy'))
      return
    }

    try {
      setBusy('deploy')
      const result = await upgradeSafeToLatest(context)
      saveUpgradeTarget(safeId, Number(result.appId))
      // Save the clone in the browser's safe registry so it opens like any other safe.
      upsertSafeRegistryEntry({
        appId: Number(result.appId),
        address: result.appAddress,
        creatorAddress: activeAddress!,
        name: result.config.name,
        network: normalizeNetworkId(activeNetwork),
      })
      await queryClient.invalidateQueries({ queryKey: ['safes'] })
    } catch (error) {
      reportError(error, t('errors.deployFailed'))
    } finally {
      setBusy(null)
    }
  }

  // Another admin (or browser) may have deployed the new safe already. Continuing with
  // it matters: a second clone would split custody between two safes.
  async function handleUseExisting() {
    setErrorMessage(null)
    const appId = Number(existingAppId.trim())
    if (!walletReady) {
      setErrorMessage(t('errors.connectAdmin'))
      return
    }
    if (!safe || !Number.isSafeInteger(appId) || appId <= 0 || appId === safe.appId) {
      setErrorMessage(t('errors.notASafe'))
      return
    }
    try {
      setBusy('existing')
      if (!isMigrated) {
        await assertMigrationTarget(context, BigInt(appId))
      } else if (algosdk.getApplicationAddress(appId).toString() !== migrationState!.custodian) {
        throw new Error(t('errors.notSuccessor'))
      }
      saveUpgradeTarget(safeId, appId)
      const network = normalizeNetworkId(activeNetwork)
      if (!getSafeRegistryEntryByAppId(appId, network)) {
        upsertSafeRegistryEntry({
          appId,
          address: algosdk.getApplicationAddress(appId).toString(),
          creatorAddress: activeAddress!,
          name: safe.name,
          network,
        })
      }
      await queryClient.invalidateQueries({ queryKey: ['safes'] })
      setExistingAppId('')
    } catch (error) {
      reportError(error, t('errors.notASafe'))
    } finally {
      setBusy(null)
    }
  }

  function handleChangeTarget() {
    clearUpgradeTarget(safeId)
    setTargetRevision((revision) => revision + 1)
  }

  async function handleCopyGuard(guard: SafeGuardCloneRecord) {
    setErrorMessage(null)
    if (!safe || !walletReady || !upgradeTarget) return

    try {
      setBusy(`guard-${guardKey(guard)}`)
      await proposeGuardCopy(context, { newSafeAppId: BigInt(upgradeTarget.appId), adminGroupId: BigInt(adminGroupId), guard })
      await refetchComparison()
    } catch (error) {
      reportError(error, t('errors.guardProposalFailed'))
    } finally {
      setBusy(null)
    }
  }

  async function handleProposeMigration() {
    setErrorMessage(null)
    if (!safe || !walletReady || !upgradeTarget) return

    try {
      setBusy('migrate')
      const { proposalId, txId } = await proposeMigrationRekey(context, {
        groupId: BigInt(adminGroupId),
        newSafeAppId: BigInt(upgradeTarget.appId),
      })
      await queryClient.invalidateQueries({ queryKey: ['proposals', safeId] })
      navigate(`/safe/${safeId}/proposals/${proposalId}`, { state: { txId } })
    } catch (error) {
      reportError(error, t('errors.migrationProposalFailed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-on-surface">{t('title')}</h1>
          <p className="mt-1 text-sm text-on-surface-variant">{t('subtitle')}</p>
        </div>
        <Link to={`/safe/${safeId}`}>
          <Button variant="secondary">
            <Icon name="arrow_back" className="text-base" />
            {t('backToDashboard')}
          </Button>
        </Link>
      </div>

      {errorMessage && (
        <div className="rounded-sm border border-error/40 bg-error-container/40 px-3 py-2 text-sm text-on-error-container">
          {errorMessage}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-mono text-xs uppercase tracking-wide text-on-surface-variant">{t('version.title')}</h2>
          <div className="space-y-2 text-sm text-on-surface-variant">
            <p>
              {t('version.deployedHash')}{' '}
              <span className="font-mono text-on-surface" data-test-id="version-hash">
                {versionStatus?.versionHash ? `${versionStatus.versionHash.slice(0, 16)}…` : t('version.detecting')}
              </span>
            </p>
            {versionStatus?.isLatest ? (
              <p className="flex items-center gap-2 text-primary">
                <Icon name="check_circle" className="text-base" /> {t('version.isLatest')}
              </p>
            ) : (
              <p className="flex items-center gap-2 text-warn">
                <Icon name="warning" className="text-base" /> {t('version.newerAvailable')}
              </p>
            )}
          </div>
          <h2 className="mb-3 mt-6 font-mono text-xs uppercase tracking-wide text-on-surface-variant">{t('adminGroup.title')}</h2>
          <FormField label={t('adminGroup.label')} hint={t('adminGroup.hint')}>
            <select
              className={inputCls}
              value={adminGroupId}
              onChange={(event) => setSelectedAdminGroupId(event.target.value)}
              data-test-id="admin-group-select"
            >
              {adminGroups.length === 0 && <option value="1">{t('adminGroup.fallbackOption')}</option>}
              {adminGroups.map((group) => (
                <option key={group.id} value={group.id}>
                  {t('adminGroup.option', { name: group.name, threshold: group.threshold, memberCount: group.memberCount })}
                </option>
              ))}
            </select>
          </FormField>
        </Card>

        <Card>
          <h2 className="mb-3 font-mono text-xs uppercase tracking-wide text-on-surface-variant">{t('upgrade.title')}</h2>
          <div className="space-y-3 text-sm text-on-surface-variant">
            <p>
              <Trans t={t} i18nKey="upgrade.intro" components={{ strong: <strong /> }} />
            </p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>{t('upgrade.step1')}</li>
              <li>{t('upgrade.step2')}</li>
              <li>{t('upgrade.step3')}</li>
            </ol>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                type="button"
                disabled={busy !== null || !walletReady || !canDeploy}
                onClick={() => void handleDeployUpgrade()}
                data-test-id="deploy-upgrade"
              >
                {busy === 'deploy' ? (
                  <Icon name="sync" className="animate-spin text-base" />
                ) : (
                  <Icon name="rocket_launch" className="text-base" />
                )}
                {busy === 'deploy' ? t('upgrade.deploying') : t('upgrade.deployButton')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy !== null || !walletReady || !migrationPlan}
                onClick={() => void handleProposeMigration()}
                data-test-id="propose-migration"
              >
                {busy === 'migrate' ? <Icon name="sync" className="animate-spin text-base" /> : <Icon name="key" className="text-base" />}
                {busy === 'migrate' ? t('upgrade.proposing') : t('upgrade.proposeButton')}
              </Button>
            </div>
            {stateFailed && !migrationState && (
              <p className="text-sm text-warn" data-test-id="migration-state-failed">
                {t('errors.planFailed')}
                <Button type="button" variant="ghost" onClick={() => void refetchState()}>
                  {t('registry.refresh')}
                </Button>
              </p>
            )}
            {isMigrated && (
              <AddressWarning message={t('upgrade.migrated')} addresses={[migrationState!.custodian]} testId="safe-migrated" />
            )}
            {upgradeTarget && !isMigrated && (
              <div
                className="rounded-sm border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-on-surface"
                data-test-id="upgrade-result"
              >
                <p>
                  <Trans
                    t={t}
                    i18nKey="upgrade.deployed"
                    values={{ appId: upgradeTarget.appId.toString() }}
                    components={{ mono: <span className="font-mono" /> }}
                  />
                </p>
                <AddressDisplay address={upgradeTarget.address} textClassName="text-xs text-on-surface-variant" />
                <p className="mt-1 text-xs text-on-surface-variant">{t('upgrade.savedHint')}</p>
                {planFailed && (
                  <p className="mt-1 text-xs text-warn" data-test-id="migration-plan-failed">
                    {t('errors.planFailed')}
                    <Button type="button" variant="ghost" onClick={() => void refetchPlan()}>
                      {t('registry.refresh')}
                    </Button>
                  </p>
                )}
                {(planFailed || migrationPlan?.moved.length === 0) && (
                  <Button type="button" variant="ghost" onClick={handleChangeTarget} data-test-id="change-upgrade-target">
                    {t('upgrade.changeTarget')}
                  </Button>
                )}
                {migrationPlan && cooldownEnd && (
                  <p className="mt-1 text-xs text-warn" data-test-id="migration-cooldown">
                    {t('upgrade.cooldownHint', { round: cooldownEnd })}
                  </p>
                )}
                {migrationPlan && !migrationPlan.isFinal && (
                  <p className="mt-1 text-xs text-on-surface" data-test-id="migration-batch-hint">
                    {t('upgrade.batchHint', { moved: migrationPlan.addresses.length, remaining: migrationPlan.remaining.length })}
                  </p>
                )}
              </div>
            )}
            {upgradeTarget && comparison && comparison.unmatchedGroups.length > 0 && (
              <p className="text-sm text-warn" data-test-id="unmatched-groups">
                {t('clone.unmatched', { groups: comparison.unmatchedGroups.join(', ') })}
              </p>
            )}
            {upgradeTarget && comparisonFailed && <p className="text-sm text-warn">{t('errors.comparisonFailed')}</p>}
            {upgradeTarget && renumbered.length > 0 && (
              <div className="text-sm text-warn" data-test-id="renumbered-groups">
                <p>{t('clone.renumbered')}</p>
                <ul className="list-disc pl-5">
                  {renumbered.map((group) => (
                    <li key={group.sourceGroupId.toString()}>
                      {group.name}: {group.sourceGroupId.toString()} → {group.newGroupId.toString()}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {upgradeTarget && comparison && comparison.missingGuards.length > 0 && (
              <div className="text-sm text-warn" data-test-id="missing-guards">
                <p>
                  {t('clone.missingGuards')} {t(isMigrated ? 'clone.proposeEach' : 'clone.afterMigration')}
                </p>
                <ul className="space-y-1">
                  {comparison.missingGuards.map((guard) => {
                    const proposal = guard.openProposal
                    return (
                      <li key={guardKey(guard)} className="flex flex-wrap items-center gap-3">
                        <span>
                          {t('clone.guard', {
                            group: guard.groupName,
                            asset: guard.assetId === 0n ? 'ALGO' : `ASA ${guard.assetId}`,
                            amount: guard.lockedAmount.toString(),
                          })}
                        </span>
                        {proposal ? (
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() =>
                              navigate(`/safe/${normalizeNetworkId(activeNetwork)}-${upgradeTarget.appId}/proposals/${proposal.id}`)
                            }
                          >
                            {t('clone.openProposal', { amount: proposal.amount.toString() })}
                          </Button>
                        ) : (
                          isMigrated && (
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={busy !== null || !walletReady}
                              onClick={() => void handleCopyGuard(guard)}
                              data-test-id="copy-guard"
                            >
                              {t('clone.proposeGuard')}
                            </Button>
                          )
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            {!upgradeTarget && migrationState && (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleUseExisting()
                }}
              >
                <FormField label={t('upgrade.existingLabel')} hint={t(isMigrated ? 'upgrade.successorHint' : 'upgrade.existingHint')}>
                  <input
                    className={inputCls}
                    inputMode="numeric"
                    value={existingAppId}
                    onChange={(event) => setExistingAppId(event.target.value)}
                    data-test-id="existing-upgrade-app-id"
                  />
                </FormField>
                <Button
                  type="submit"
                  variant="ghost"
                  disabled={busy !== null || !walletReady || !existingAppId.trim()}
                  data-test-id="use-existing-upgrade"
                >
                  {t('upgrade.useExisting')}
                </Button>
              </form>
            )}
            {!upgradeTarget && !isMigrated && migrationState && migrationState.movedAddresses.length > 0 && (
              <AddressWarning message={t('upgrade.started')} addresses={migrationState.movedAddresses} testId="migration-started" />
            )}
            {migrationPlan && migrationPlan.heldElsewhere.length > 0 && (
              <AddressWarning
                message={t('errors.heldElsewhere')}
                addresses={migrationPlan.heldElsewhere}
                testId="migration-held-elsewhere"
              />
            )}
            {migrationPlan && migrationPlan.missingOnNewSafe.length > 0 && (
              <div>
                <AddressWarning
                  message={t('upgrade.missingOnNewSafe')}
                  addresses={migrationPlan.missingOnNewSafe}
                  testId="migration-missing-on-new-safe"
                />
                <Button type="button" variant="ghost" onClick={() => void refetchPlan()}>
                  <Icon name="refresh" className="text-base" /> {t('registry.refresh')}
                </Button>
              </div>
            )}
            {migrationPlan && migrationPlan.notControlled.length > 0 && (
              <AddressWarning
                message={t('upgrade.notControlled')}
                addresses={migrationPlan.notControlled}
                testId="migration-not-controlled"
              />
            )}
          </div>
        </Card>
      </div>

      <Card>
        <h2 className="mb-3 font-mono text-xs uppercase tracking-wide text-on-surface-variant">{t('registry.title')}</h2>
        <p className="mb-4 text-sm text-on-surface-variant">{t('registry.description')}</p>
        {unregistered && unregistered.length > 0 && (
          <AddressWarning message={t('registry.unregistered')} addresses={unregistered} testId="unregistered-addresses" />
        )}
        {(unregisteredFailed || unregistered === null) && (
          <p className="mb-4 text-sm text-warn" data-test-id="unregistered-unknown">
            {t('registry.unregisteredUnknown')}
          </p>
        )}

        <form
          className="mb-4 grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]"
          onSubmit={(event) => {
            event.preventDefault()
            void handleRegistryChange('add', newAddress, newLabel)
          }}
        >
          <FormField label={t('registry.addressLabel')} hint={t('registry.addressHint')}>
            <input
              className={inputCls}
              value={newAddress}
              onChange={(event) => setNewAddress(event.target.value)}
              placeholder={t('registry.addressPlaceholder')}
              data-test-id="rekeyed-address-input"
            />
          </FormField>
          <FormField label={t('registry.labelLabel')} hint={t('registry.labelHint')}>
            <input
              className={inputCls}
              value={newLabel}
              onChange={(event) => setNewLabel(event.target.value)}
              placeholder={t('registry.labelPlaceholder')}
            />
          </FormField>
          <div className="flex items-end pb-1">
            <Button type="submit" disabled={busy !== null || !walletReady} data-test-id="rekeyed-address-add">
              {busy === 'registry-add' ? (
                <Icon name="sync" className="animate-spin text-base" />
              ) : (
                <Icon name="add" className="text-base" />
              )}
              {t('registry.proposeAdd')}
            </Button>
          </div>
        </form>

        <div className="space-y-2" data-test-id="rekeyed-address-list">
          {(rekeyedAddresses ?? []).length === 0 && <p className="text-sm text-on-surface-variant">{t('registry.empty')}</p>}
          {(rekeyedAddresses ?? []).map((record) => (
            <div
              key={record.address}
              className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-outline-variant bg-surface-container-low px-3 py-2"
            >
              <div className="min-w-0">
                <AddressDisplay address={record.address} textClassName="text-sm text-on-surface" />
                <p className="text-xs text-on-surface-variant">
                  {t('registry.recordMeta', { label: record.label || t('registry.unlabelled'), round: record.addedRound.toString() })}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                disabled={busy !== null || !walletReady}
                onClick={() => void handleRegistryChange('remove', record.address)}
              >
                {busy === `registry-remove-${record.address}` ? (
                  <Icon name="sync" className="animate-spin text-base" />
                ) : (
                  <Icon name="delete" className="text-base" />
                )}
                {t('registry.proposeRemove')}
              </Button>
            </div>
          ))}
        </div>
        <div className="mt-3">
          <Button type="button" variant="ghost" onClick={() => void refetchRekeyed()}>
            <Icon name="refresh" className="text-base" /> {t('registry.refresh')}
          </Button>
        </div>
      </Card>
    </div>
  )
}
