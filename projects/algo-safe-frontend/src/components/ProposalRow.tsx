import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { Proposal } from '../services/types'
import { StatusBadge } from './ui/StatusBadge'
import { Button } from './ui/Button'

export function ProposalRow({
  p,
  safeId,
  onApprove,
  onExecute,
}: {
  p: Proposal
  safeId: string
  onApprove?: (p: Proposal) => void
  onExecute?: (proposal: Proposal) => void
}) {
  const { t } = useTranslation('proposals')
  const nav = useNavigate()
  // The arguments of an app call are only shown on the proposal's own page, so approve and execute it there.
  const hasAppCall = p.txPreview.some((tx) => tx.appCall)
  const canApprove = p.status === 'pending' && !p.userHasApproved && !p.unreadable && !hasAppCall
  const canExecute = !p.unreadable && !hasAppCall && (p.status === 'ready' || (p.status === 'pending' && p.approvals >= p.threshold))
  return (
    <div className="flex items-center justify-between gap-4 border-b border-outline-variant py-4 last:border-0">
      <button className="min-w-0 text-left" onClick={() => nav(`/safe/${safeId}/proposals/${p.id}`)}>
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-on-surface-variant">#{p.id}</span>
          <span className="font-medium text-on-surface">{p.title}</span>
        </div>
        {/* Proposals can be approved from this row, so it must say what they do. */}
        <p className="mt-1 text-sm text-on-surface-variant [overflow-wrap:anywhere]">{p.description}</p>
        <div className="mt-1 text-xs text-on-surface-variant">
          {p.date} · {t('row.consensus', { approvals: p.approvals, threshold: p.threshold })}
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-3">
        <StatusBadge status={p.status}>{t(`status.${p.status}`, { defaultValue: p.status })}</StatusBadge>
        {canApprove && onApprove && (
          <Button variant="secondary" onClick={() => onApprove(p)}>
            {t('row.approve')}
          </Button>
        )}
        {canExecute && onExecute && <Button onClick={() => onExecute(p)}>{t('row.execute')}</Button>}
      </div>
    </div>
  )
}
