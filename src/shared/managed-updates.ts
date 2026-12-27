import type { components } from './contract.gen'

/** Targets originate in the installer. A request references an offer, never a script or URL. */
export type ManagedTarget = components['schemas']['UpdateTarget'] & {
  id: 'server' | 'connector' | 'desktop'
}

export interface ManagedResult {
  id: ManagedTarget['id']
  status: 'running' | 'succeeded' | 'failed' | 'unknown'
  detail: string
}

export interface ManagedState {
  enabled: boolean
  results: ManagedResult[]
}
