import type { components } from './admin-contract.gen'
import type { ApiReply } from './api'

export type PlatformsView = components['schemas']['PlatformsView']
export type PlatformView = components['schemas']['PlatformView']
export type PlatformHealth = components['schemas']['PlatformHealthView']
export type PlatformControlResult = components['schemas']['ModelControlResult']
type ApplyBody = components['schemas']['PlatformApplyBody']
export type PlatformKey = ApplyBody['platform']
/** The Client API revision that serves `/admin/v1/platforms`. */
export const PLATFORMS_API_REVISION = 11
export interface PlatformApplyInput {
  requestId: ApplyBody['request_id']
  expectedRevision: ApplyBody['expected_revision']
  platform: PlatformKey
  enabled: boolean
  settings: NonNullable<ApplyBody['settings']>
  secrets: NonNullable<ApplyBody['secrets']>
}
export interface PlatformsBridge {
  read(characterId: string): Promise<ApiReply<PlatformsView>>
  apply(characterId: string, input: PlatformApplyInput): Promise<ApiReply<PlatformControlResult>>
}

export type PlatformHealthSummary =
  | { kind: 'disabled' }
  | { kind: 'unset' }
  | { kind: 'error'; category: string }
  | { kind: 'connected'; accounts: string[] }
  | { kind: 'connecting' }

/** Pure status projection shared between renderer and headless tests. */
export function describePlatformHealth(
  health: PlatformHealth,
  configured: boolean,
): PlatformHealthSummary {
  if (!health.enabled) return configured ? { kind: 'disabled' } : { kind: 'unset' }
  if (health.healthy === false && health.last_error_category)
    return { kind: 'error', category: health.last_error_category }
  if (health.connected)
    return {
      kind: 'connected',
      accounts: health.accounts.map(
        (account) => account.display_name || account.external_account_id,
      ),
    }
  if (health.last_error_category) return { kind: 'error', category: health.last_error_category }
  return { kind: 'connecting' }
}
