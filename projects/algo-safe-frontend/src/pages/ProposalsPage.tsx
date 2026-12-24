// src/pages/ProposalsPage.tsx
import { useSnackbar } from 'notistack'
import { useTranslation } from 'react-i18next'
import { useSafeId } from '../lib/SafeContext'
import { useProposals, useApproveProposal, useExecuteProposal } from '../hooks'
import { reviewErrorKey } from '../services/proposalStatus'
import { ProposalRow } from '../components/ProposalRow'
import { Card } from '../components/ui/Card'
import { Skeleton } from '../components/ui/Skeleton'
import { StatCard } from '../components/ui/StatCard'

export function ProposalsPage() {
  const { t } = useTranslation('proposals')
  const { enqueueSnackbar } = useSnackbar()
  const safeId = useSafeId()
  const { data, isError, isLoading } = useProposals()
  const approve = useApproveProposal()
  const execute = useExecuteProposal()

  const ps = data?.proposals ?? []
  const missingIds = data?.missingIds ?? []
  const actionRequired = ps.filter((p) => p.status === 'ready')
  const awaiting = ps.filter((p) => p.status === 'pending' && !p.userHasApproved)
  const inProgress = ps.filter((p) => p.status === 'pending' && p.userHasApproved)
  const completed = ps.filter((p) => ['executed', 'cancelled', 'expired', 'invalidated'].includes(p.status))
  const avg = ps.length ? Math.round((ps.reduce((s, p) => s + p.approvals / p.threshold, 0) / ps.length) * 100) : 0

  const section = (title: string, list: typeof ps) =>
    list.length > 0 && (
      <section>
        <h2 className="mb-2 font-mono text-xs uppercase tracking-wide text-on-surface-variant">{title}</h2>
        <Card>
          {list.map((p) => (
            <ProposalRow
              key={p.id}
              p={p}
              safeId={safeId}
              onApprove={(proposal) =>
                approve.mutate(proposal, {
                  onSuccess: () => enqueueSnackbar(t('detail.toasts.approved'), { variant: 'success' }),
                  onError: (error) => enqueueSnackbar(t(reviewErrorKey(error, 'approveFailed')), { variant: 'error' }),
                })
              }
              onExecute={(proposal) =>
                execute.mutate(
                  { proposal },
                  { onError: (error) => enqueueSnackbar(t(reviewErrorKey(error, 'executionFailed')), { variant: 'error' }) },
                )
              }
            />
          ))}
        </Card>
      </section>
    )

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold text-on-surface">{t('list.title')}</h1>

      {isError && (
        <div role="alert" className="rounded-md border border-error/40 bg-error/10 p-4 text-sm text-error">
          {t('list.loadFailed')}
        </div>
      )}

      {/* Stat cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard label={t('list.readyToExecute')} value={actionRequired.length} />
        <StatCard label={t('list.awaitingYourApproval')} value={awaiting.length} />
        <StatCard label={t('list.avgConsensus')} value={`${avg}%`} />
      </div>

      {/* Grouped sections */}
      {section(t('list.readyToExecute'), actionRequired)}
      {section(t('list.awaitingYourApproval'), awaiting)}
      {section(t('list.awaitingOtherSigners'), inProgress)}
      {section(t('list.completed'), completed)}

      {/* Empty state */}
      {data && ps.length === 0 && missingIds.length === 0 && (
        <div className="rounded-md border border-outline-variant bg-surface-container p-10 text-center text-sm text-on-surface-variant">
          {t('list.empty')}
        </div>
      )}
      {missingIds.length > 0 && (
        <p className="text-sm text-on-surface-variant">{t('list.missing', { ids: missingIds.map((id) => `#${id}`).join(', ') })}</p>
      )}
      {isLoading && <Skeleton className="h-48 w-full" />}
    </div>
  )
}
