import type { components } from './contract.gen'

export interface SyncHint {
  replacement?: boolean
  person_id?: string
  conversations: components['schemas']['Conversation'][]
  works: { work_id: string; revision: number; steps_token?: string }[]
  activity: components['schemas']['Activity'][]
  character?: {
    id: string
    revision: number
    avatar_revision: number
    soul?: { revision: string; active_revision: string }
  }
}

/** A scope invalidation contains no message, approval or grant data. */
export function receiptChanged(
  kind: string,
  data: unknown,
  area: 'delivery' | 'approvals' | 'agent-shares' | 'computer-access',
) {
  if (kind === 'refresh') return !(data as { receiptScopes?: boolean })?.receiptScopes
  return kind === 'receipts' && (data as { areas: string[] }).areas.includes(area)
}

// The catalog and link-code views already have precise local invalidations.
// Preserve the original broadcast for legacy servers and unknown projections.
export function refreshTargets(kind: string, data: unknown) {
  if (kind !== 'refresh') return [kind]
  const { scope, areas } = (data ?? {}) as { scope?: string; areas?: string[] }
  if (scope !== undefined) {
    if (areas?.length) return [kind]
    if (scope === 'work') return ['work-projection']
    return scope === 'agent-progress' ? [scope] : [kind]
  }
  if (!areas?.length || !areas.every((area) => area === 'me' || area === 'catalog')) return [kind]
  return areas.map((area) => (area === 'me' ? 'link-code' : 'connector'))
}
