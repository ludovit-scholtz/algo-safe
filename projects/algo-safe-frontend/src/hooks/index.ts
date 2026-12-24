// src/hooks/index.ts
import { currentLocale } from '../i18n/instance'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNetwork, useWallet } from '@txnlab/use-wallet-react'
import { useSafeId } from '../lib/SafeContext'
import { normalizeNetworkId } from '../lib/safeRegistry'
import { useServices } from '../services'
import { fetchLiveSignerGroupDetail, fetchLiveSignerGroups } from '../services/algoSafeGroups'
import {
  approveLiveProposal,
  cancelLiveProposal,
  executeLiveProposal,
  fetchLiveProposal,
  fetchLiveProposals,
  type ExecuteProposalLifecycle,
} from '../services/algoSafeProposals'
import type { CreateSafeInput, PolicyChangeInput, Proposal, RegisterAgentInput } from '../services/types'

type ExecuteProposalInput = { proposal: Proposal } & ExecuteProposalLifecycle

export const useSafes = () => {
  const { safe } = useServices()
  const { activeAddress } = useWallet()
  const { activeNetwork } = useNetwork()

  return useQuery({
    queryKey: ['safes', activeAddress, normalizeNetworkId(activeNetwork)],
    queryFn: () => safe.listSafes({ creatorAddress: activeAddress, network: normalizeNetworkId(activeNetwork) }),
    enabled: !!activeAddress,
  })
}
export const useSafe = (safeId?: string) => {
  const { safe } = useServices()
  return useQuery({ queryKey: ['safe', safeId], queryFn: () => safe.getSafe(safeId!), enabled: !!safeId })
}
export const useAssets = (safeId?: string) => {
  const { safe } = useServices()
  return useQuery({ queryKey: ['assets', safeId], queryFn: () => safe.listAssets(safeId!), enabled: !!safeId })
}
export const useTreasury = (safeId?: string) => {
  const { safe } = useServices()
  return useQuery({ queryKey: ['treasury', safeId], queryFn: () => safe.getTreasury(safeId!), enabled: !!safeId })
}

export const useAgents = () => {
  const { safe } = useServices()
  return useQuery({ queryKey: ['agents'], queryFn: () => safe.listAgents() })
}
export const usePolicy = (agentId?: string) => {
  const { safe } = useServices()
  return useQuery({ queryKey: ['policy', agentId], queryFn: () => safe.getPolicy(agentId!), enabled: !!agentId })
}
export const useSignerGroups = () => {
  const safeId = useSafeId()
  const safeQuery = useSafe(safeId)
  const safe = safeQuery.data
  const { algodClient } = useWallet()

  const signerGroupsQuery = useQuery({
    queryKey: ['signer-groups', safeId, safe?.appId],
    enabled: !!safe,
    queryFn: () => fetchLiveSignerGroups(algodClient, safe!),
  })

  return {
    ...signerGroupsQuery,
    isLoading: safeQuery.isLoading || signerGroupsQuery.isLoading,
    isFetching: safeQuery.isFetching || signerGroupsQuery.isFetching,
  }
}
export const useSignerGroup = (groupId?: string) => {
  const safeId = useSafeId()
  const safeQuery = useSafe(safeId)
  const safe = safeQuery.data
  const { algodClient, activeAddress } = useWallet()

  const signerGroupQuery = useQuery({
    queryKey: ['signer-group', safeId, groupId, safe?.appId, activeAddress],
    enabled: !!safe && !!groupId,
    queryFn: () => fetchLiveSignerGroupDetail(algodClient, safe!, groupId!, activeAddress),
  })

  return {
    ...signerGroupQuery,
    isLoading: safeQuery.isLoading || signerGroupQuery.isLoading,
    isFetching: safeQuery.isFetching || signerGroupQuery.isFetching,
  }
}
export const useProposals = () => {
  const safeId = useSafeId()
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress } = useWallet()

  return useQuery({
    queryKey: ['proposals', safeId, safe?.appId, activeAddress, currentLocale()],
    enabled: !!safe,
    queryFn: () => fetchLiveProposals({ algodClient, safe: safe!, activeAddress }),
  })
}
export const useProposal = (id?: string) => {
  const safeId = useSafeId()
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress } = useWallet()

  return useQuery({
    queryKey: ['proposal', safeId, id, safe?.appId, activeAddress, currentLocale()],
    enabled: !!id && !!safe,
    queryFn: () => fetchLiveProposal({ algodClient, safe: safe!, activeAddress }, id!),
  })
}

export const useEurdBalance = () => {
  const { quantoz } = useServices()
  return useQuery({ queryKey: ['eurd'], queryFn: () => quantoz.getEurdBalance() })
}
export const useQuantozTransactions = () => {
  const { quantoz } = useServices()
  return useQuery({ queryKey: ['qtx'], queryFn: () => quantoz.getTransactions() })
}

export function useCreateSafe() {
  const { safe } = useServices()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateSafeInput) => safe.createSafe(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['safes'] }),
  })
}
export function useRegisterAgent() {
  const { safe } = useServices()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: RegisterAgentInput) => safe.registerAgent(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['agents'] })
      qc.invalidateQueries({ queryKey: ['proposals'] })
    },
  })
}
export function useProposePolicyChange() {
  const { safe } = useServices()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: PolicyChangeInput) => safe.proposePolicyChange(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['proposals'] }),
  })
}
export function useApproveProposal() {
  const safeId = useSafeId()
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress, transactionSigner } = useWallet()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (proposal: Proposal) => approveLiveProposal({ algodClient, safe: safe!, activeAddress, transactionSigner }, proposal),
    // Also after a failure: the approval is rejected when the payload changed, and the signer must then see the new one.
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['proposals', safeId] })
      qc.invalidateQueries({ queryKey: ['proposal', safeId, id] })
    },
  })
}
export function useRejectProposal() {
  const safeId = useSafeId()
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress, transactionSigner } = useWallet()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => cancelLiveProposal({ algodClient, safe: safe!, activeAddress, transactionSigner }, id),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: ['proposals', safeId] })
      qc.invalidateQueries({ queryKey: ['proposal', safeId, id] })
    },
  })
}
export function useExecuteProposal() {
  const safeId = useSafeId()
  const { data: safe } = useSafe(safeId)
  const { algodClient, activeAddress, transactionSigner } = useWallet()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ proposal, onSubmitted, onConfirmed }: ExecuteProposalInput) =>
      executeLiveProposal({ algodClient, safe: safe!, activeAddress, transactionSigner }, proposal, { onSubmitted, onConfirmed }),
    // Also after a failure: it is refused when the contents changed, and the signer must then see the new ones.
    onSettled: (_d, _e, { proposal }) => {
      qc.invalidateQueries({ queryKey: ['proposals', safeId] })
      qc.invalidateQueries({ queryKey: ['proposal', safeId, proposal.id] })
      qc.invalidateQueries({ queryKey: ['signer-groups', safeId] })
      qc.invalidateQueries({ queryKey: ['safe-holdings', safeId] })
      qc.invalidateQueries({ queryKey: ['assets', safeId] })
      qc.invalidateQueries({ queryKey: ['treasury', safeId] })
    },
  })
}
