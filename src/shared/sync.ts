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
