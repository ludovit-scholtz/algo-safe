// src/pages/ProposalDetailPage.tsx
import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useParams, useNavigate } from 'react-router-dom'
import { useSnackbar } from 'notistack'
import { useWallet } from '@txnlab/use-wallet-react'
import { useProposal, useSafe, useApproveProposal, useRejectProposal, useExecuteProposal } from '../hooks'
import { reviewErrorKey } from '../services/proposalStatus'
import { AppCallDetails } from '../components/AppCallDetails'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { Icon } from '../components/ui/Icon'
import { Skeleton } from '../components/ui/Skeleton'
import { StatusBadge } from '../components/ui/StatusBadge'
import { fmtEur, fmtNum } from '../lib/format'

// Chip for transaction type: pay/axfer/appl/keyreg/acfg/rekey
const TX_TYPE_STYLES: Record<string, string> = {
  pay: 'bg-secondary-container/20 text-secondary border-secondary-container',
  axfer: 'bg-on-primary-container/20 text-primary border-on-primary-container/30',
  appl: 'bg-warn/15 text-warn border-warn/20',
  keyreg: 'bg-surface-container-high text-on-surface-variant border-outline-variant',
  acfg: 'bg-tertiary-container/20 text-tertiary border-tertiary-container',
  rekey: 'bg-error-container/30 text-error border-error-container',
}
const TxChip = ({ type }: { type: string }) => (
  <span
    className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide border ${TX_TYPE_STYLES[type] ?? TX_TYPE_STYLES.keyreg}`}
  >
    {type}
  </span>
)

export const ProposalDetailPage = () => {
  const { t } = useTranslation('proposals')
  // New nested route: /safe/:safeId/proposals/:id
  const { safeId, id } = useParams<{ safeId: string; id: string }>()
  const navigate = useNavigate()
  const { enqueueSnackbar } = useSnackbar()

  const { data: proposal, isLoading } = useProposal(id)
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress } = useWallet()
  const approveProposal = useApproveProposal()
  const rejectProposal = useRejectProposal()
  const executeProposal = useExecuteProposal()

  const backPath = `/safe/${safeId}/proposals`
  const [executionStatus, setExecutionStatus] = useState<{
    phase: 'idle' | 'submitting' | 'submitted' | 'confirmed'
    txId?: string
    confirmedRound?: number
  }>({ phase: 'idle' })

  // ── Loading state ─────────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <div className="max-w-[1440px] mx-auto">
        <div className="flex flex-col gap-4 mb-8">
          <Skeleton className="h-9 w-80" />
          <Skeleton className="h-5 w-48" />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 flex flex-col gap-4">
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
          <div className="lg:col-span-4">
            <Skeleton className="h-64 w-full" />
          </div>
        </div>
      </div>
    )
  }

  // ── Not found ─────────────────────────────────────────────────────────────
  if (!proposal) {
    return (
      <div className="max-w-[1440px] mx-auto">
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="w-14 h-14 rounded-full bg-surface-container-high flex items-center justify-center mb-4">
            <Icon name="search_off" className="text-on-surface-variant text-[28px]" />
          </div>
          <h3 className="text-lg font-semibold text-on-surface mb-1">{t('detail.notFoundTitle')}</h3>
          <p className="text-sm text-on-surface-variant mb-6">
            <Trans
              t={t}
              i18nKey="detail.notFoundBody"
              tOptions={{ interpolation: { escapeValue: true } }}
              shouldUnescape
              values={{ id }}
              components={{ id: <span className="font-mono text-on-surface" /> }}
            />
          </p>
          <Button variant="secondary" onClick={() => navigate(backPath)}>
            <Icon name="arrow_back" className="text-[16px]" />
            {t('detail.back')}
          </Button>
        </div>
      </div>
    )
  }

  const isStale = proposal.status === 'expired' || proposal.status === 'invalidated'
  const isTerminal = proposal.status === 'executed' || proposal.status === 'cancelled' || isStale
  const canExecute = !proposal.unreadable && (proposal.status === 'ready' || (proposal.approvals >= proposal.threshold && !isTerminal))
  // v3.3.0 (2026-10-14 audit M-01): only the proposer may cancel a live proposal;
  // any connected member may clean up one that is expired, or invalidated because a member was
  // removed or the group was deactivated.
  const isProposer = !!activeAddress && proposal.proposer === activeAddress
  const canCancel = ((proposal.status === 'pending' || proposal.status === 'ready') && isProposer) || (isStale && !!activeAddress)
  const approveLabel = proposal.userHasApproved ? t('detail.approved') : t('detail.approve')
  const statusLabel = t(`status.${proposal.status}`, { defaultValue: proposal.status })
  const progressPct = Math.min(100, Math.round((proposal.approvals / proposal.threshold) * 100))

  const handleApprove = () => {
    approveProposal.mutate(proposal, {
      onSuccess: () => enqueueSnackbar(t('detail.toasts.approved'), { variant: 'success' }),
      onError: (error) => enqueueSnackbar(t(reviewErrorKey(error, 'approveFailed')), { variant: 'error' }),
    })
  }

  const handleReject = () => {
    rejectProposal.mutate(proposal.id, {
      onSuccess: () => enqueueSnackbar(t('detail.toasts.cancelled'), { variant: 'default' }),
      onError: () => enqueueSnackbar(t('detail.toasts.cancelFailed'), { variant: 'error' }),
    })
  }

  const handleExecute = () => {
    setExecutionStatus({ phase: 'submitting' })
    executeProposal.mutate(
      {
        proposal,
        onSubmitted: ({ txId }) => {
          setExecutionStatus({ phase: 'submitted', txId })
          enqueueSnackbar(t('detail.toasts.submitted', { txId }), { variant: 'info' })
        },
        onConfirmed: ({ txId, confirmedRound }) => {
          setExecutionStatus({ phase: 'confirmed', txId, confirmedRound })
          enqueueSnackbar(t('detail.toasts.confirmed', { round: confirmedRound }), { variant: 'success' })
        },
      },
      {
        onSuccess: ({ txId, confirmedRound }) => {
          navigate(`/safe/${safeId}`, {
            replace: true,
            state: {
              executionSuccess: {
                txId,
                confirmedRound,
                proposalId: proposal.id,
              },
            },
          })
        },
        onError: (error) => {
          setExecutionStatus({ phase: 'idle' })
          enqueueSnackbar(t(reviewErrorKey(error, 'executionFailed')), { variant: 'error' })
        },
      },
    )
  }

  return (
    <div className="max-w-[1440px] mx-auto flex flex-col gap-6">
      {/* ── Page header ─────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1 text-sm text-on-surface-variant">
            <button onClick={() => navigate(backPath)} className="hover:text-primary transition-colors flex items-center gap-1 font-medium">
              <Icon name="arrow_back" className="text-[14px]" />
              {t('detail.breadcrumb')}
            </button>
            <Icon name="chevron_right" className="text-[14px]" />
            <span className="font-mono">#{proposal.id}</span>
          </div>
          <div className="flex items-center flex-wrap gap-3">
            <h2 className="text-3xl font-bold text-on-surface tracking-tight">{proposal.title}</h2>
            <StatusBadge status={proposal.status}>{statusLabel}</StatusBadge>
          </div>
          <p className="text-sm text-on-surface-variant mt-1">{proposal.date}</p>
        </div>
      </div>

      {proposal.status === 'ready' && (
        <div className="rounded-md border border-primary/20 bg-primary/10 px-5 py-4 flex items-start gap-3">
          <Icon name="rocket_launch" className="text-primary text-[22px] flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-on-surface mb-0.5">{t('detail.readyTitle')}</p>
            <p className="text-sm text-on-surface-variant leading-relaxed">{t('detail.readyBody')}</p>
          </div>
        </div>
      )}

      {/* ── Two-column layout ───────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* ── LEFT: Details ─────────────────────────────────────────────── */}
        <div className="lg:col-span-8 flex flex-col gap-6">
          {/* Human summary */}
          <Card>
            <div className="flex items-center gap-2 mb-4 pb-3 border-b border-outline-variant">
              <Icon name="description" className="text-primary text-[20px]" />
              <h3 className="text-base font-semibold text-on-surface">{t('detail.summary')}</h3>
            </div>
            <p className="text-sm text-on-surface-variant leading-relaxed [overflow-wrap:anywhere]">{proposal.description}</p>
          </Card>

          {/* Transaction group preview */}
          <Card>
            <div className="flex items-center gap-2 mb-4 pb-3 border-b border-outline-variant">
              <Icon name="receipt_long" className="text-primary text-[20px]" />
              <h3 className="text-base font-semibold text-on-surface">{t('detail.previewTitle')}</h3>
              <span className="ml-auto text-xs text-on-surface-variant font-medium">
                {t('detail.txCount', { count: proposal.txPreview.length })}
              </span>
            </div>

            {proposal.txPreview.length === 0 ? (
              <p className="text-sm text-on-surface-variant italic">{t('detail.noTransactions')}</p>
            ) : (
              <div className="space-y-2">
                {/* TxChip row + TransactionPreview for each line */}
                {proposal.txPreview.map((tx, i) => (
                  <div key={i} className="flex items-start gap-3 rounded-md border border-outline-variant bg-surface-container-lowest p-3">
                    <div className="flex-shrink-0 pt-0.5">
                      <TxChip type={tx.type} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-on-surface">{tx.summary}</p>
                      <p className="font-mono text-xs text-on-surface-variant mt-0.5 leading-relaxed [overflow-wrap:anywhere]">
                        {tx.detail}
                      </p>
                      {tx.type === 'appl' && tx.appCall && safe && (
                        <AppCallDetails appCall={tx.appCall} algodClient={algodClient} network={safe.network} />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Policy checks */}
          {proposal.policyChecks.length > 0 && (
            <Card>
              <div className="flex items-center gap-2 mb-4 pb-3 border-b border-outline-variant">
                <Icon name="policy" className="text-primary text-[20px]" />
                <h3 className="text-base font-semibold text-on-surface">{t('detail.policyChecks')}</h3>
              </div>

              <div className="flex flex-col gap-2">
                {proposal.policyChecks.map((check, i) => (
                  <div
                    key={i}
                    className={`flex items-center gap-3 rounded-md px-4 py-3 border ${
                      check.passed
                        ? 'bg-on-primary-container/20 border-on-primary-container/30'
                        : 'bg-error-container/30 border-error-container/50'
                    }`}
                  >
                    <Icon
                      name={check.passed ? 'check_circle' : 'cancel'}
                      className={`text-[20px] flex-shrink-0 ${check.passed ? 'text-primary' : 'text-error'}`}
                    />
                    <span className={`text-sm font-medium ${check.passed ? 'text-on-surface' : 'text-on-error-container'}`}>
                      {check.label}
                    </span>
                    <span className="ml-auto text-xs font-semibold font-mono">
                      {check.passed ? (
                        <span className="text-primary">{t('detail.pass')}</span>
                      ) : (
                        <span className="text-error">{t('detail.fail')}</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>

        {/* ── RIGHT: Action panel (sticky) ──────────────────────────────── */}
        <div className="lg:col-span-4">
          <div className="sticky top-6 flex flex-col gap-4">
            <Card>
              {executionStatus.phase !== 'idle' && executionStatus.phase !== 'confirmed' && (
                <div className="mb-5 rounded-md border border-primary/20 bg-primary/10 px-4 py-3">
                  <div className="flex items-start gap-3">
                    <Icon name="sync" className="mt-0.5 animate-spin text-primary text-[18px]" />
                    <div className="space-y-1 text-sm">
                      <p className="font-semibold text-on-surface">
                        {executionStatus.phase === 'submitting' ? t('detail.submittingTitle') : t('detail.waitingTitle')}
                      </p>
                      <p className="text-on-surface-variant">
                        {executionStatus.phase === 'submitting'
                          ? t('detail.submittingBody')
                          : t('detail.waitingBody', { txId: executionStatus.txId ?? '' })}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Approval progress */}
              <div className="mb-5">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-semibold text-on-surface">{t('detail.approvals')}</span>
                  <span className="text-sm font-bold text-on-surface">
                    {proposal.approvals}
                    <span className="text-on-surface-variant font-medium"> / {proposal.threshold}</span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-surface-container-lowest overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${progressPct >= 100 ? 'bg-primary' : 'bg-primary'}`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                {canExecute && proposal.status !== 'executed' && (
                  <p className="text-xs text-primary font-medium mt-1.5 flex items-center gap-1">
                    <Icon name="check_circle" className="text-[12px]" />
                    {t('detail.thresholdReached')}
                  </p>
                )}
              </div>

              {/* Asset / amount */}
              {proposal.amount != null && proposal.asset && (
                <div className="rounded-md bg-surface-container-high border border-outline-variant px-4 py-3 mb-5">
                  <div className="text-xs text-on-surface-variant mb-0.5">{t('detail.transactionAmount')}</div>
                  <div className="text-xl font-bold text-on-surface">
                    {proposal.asset === 'EURD' || proposal.asset === 'EUR'
                      ? fmtEur(proposal.amount)
                      : `${fmtNum(proposal.amount)} ${proposal.asset}`}
                  </div>
                  <div className="text-xs text-on-surface-variant mt-0.5">{t('detail.asset', { asset: proposal.asset })}</div>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-col gap-2">
                <Button
                  variant="primary"
                  className="w-full justify-center"
                  disabled={
                    isTerminal ||
                    proposal.unreadable ||
                    proposal.userHasApproved ||
                    proposal.status === 'ready' ||
                    approveProposal.isPending
                  }
                  onClick={handleApprove}
                >
                  <Icon name="thumb_up" className="text-[16px]" />
                  {approveProposal.isPending ? t('detail.approving') : approveLabel}
                </Button>

                {canCancel && (
                  <Button variant="danger" className="w-full justify-center" disabled={rejectProposal.isPending} onClick={handleReject}>
                    <Icon name="close" className="text-[16px]" />
                    {rejectProposal.isPending ? t('detail.cancelling') : t('detail.cancelProposal')}
                  </Button>
                )}

                {canExecute && (
                  <Button
                    variant="secondary"
                    className="w-full justify-center"
                    disabled={executeProposal.isPending || executionStatus.phase !== 'idle'}
                    onClick={handleExecute}
                  >
                    <Icon name="rocket_launch" className="text-[16px]" />
                    {executionStatus.phase === 'submitted'
                      ? t('detail.awaitingConfirmation')
                      : executeProposal.isPending || executionStatus.phase === 'submitting'
                        ? t('detail.submitting')
                        : t('detail.executeOnChain')}
                  </Button>
                )}
              </div>

              {isTerminal && (
                <p className="text-xs text-on-surface-variant text-center mt-3">{t('detail.terminalNotice', { status: statusLabel })}</p>
              )}
            </Card>

            {/* Status info card */}
            <div className="rounded-md border border-outline-variant bg-surface-container px-4 py-3">
              <div className="flex items-center gap-2 mb-2">
                <Icon name="info" className="text-on-surface-variant text-[16px]" />
                <span className="text-xs font-semibold text-on-surface uppercase tracking-wide">{t('detail.statusHeading')}</span>
              </div>
              <div className="flex flex-wrap gap-y-2">
                <div className="w-full flex justify-between text-xs">
                  <span className="text-on-surface-variant">{t('detail.proposalId')}</span>
                  <span className="font-mono text-on-surface">#{proposal.id}</span>
                </div>
                <div className="w-full flex justify-between text-xs items-center">
                  <span className="text-on-surface-variant">{t('detail.statusHeading')}</span>
                  <StatusBadge status={proposal.status}>{statusLabel}</StatusBadge>
                </div>
                <div className="w-full flex justify-between text-xs">
                  <span className="text-on-surface-variant">{t('detail.threshold')}</span>
                  <span className="text-on-surface">{t('detail.signatures', { count: proposal.threshold })}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
