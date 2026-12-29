import type { components } from './contract.gen'

export interface SyncHint {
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
