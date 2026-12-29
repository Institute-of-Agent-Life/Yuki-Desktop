import type { Work } from '../../shared/api'
import type { Status } from '../components/Controls'

type StateKey =
  'running' | 'waiting' | 'waitingUser' | 'paused' | 'completed' | 'failed' | 'cancelled'
export const states: Record<Work['state'], [Status, StateKey]> = {
  queued: ['running', 'running'],
  running: ['running', 'running'],
  waiting_external: ['waiting', 'waiting'],
  waiting_user: ['waiting', 'waitingUser'],
  suspended: ['waiting', 'paused'],
  completed: ['done', 'completed'],
  failed: ['failed', 'failed'],
  cancelled: ['offline', 'cancelled'],
}

// LinkedWork carries the persisted state as a string. A newer server may name
// a state that the full Work view did not yet have when this build shipped.
export function linkedState(state: string) {
  return states[state as Work['state']]?.[1]
}
