import type { ApiReply, Connection } from './api'
import type { ProviderPreset } from './models'

// The sandbox's size: terminal only, plus a headless browser, plus a watchable desktop.
export type SandboxProfile = 'lite' | 'headless' | 'desktop'
export interface LocalBotInstallation {
  directory: string
  address: string
  image: string
  port: number
  characterName: string
  personName: string
  sandboxProfile?: SandboxProfile
  personRequestId: string
  pairRequestId: string
  superuserRequestId?: string
  personId?: string
}
export interface LocalSnowLumaState {
  configured: boolean
  enabled: boolean
  running: boolean
}
export interface LocalBotState {
  busy?: boolean
  docker: boolean
  bundled: boolean
  installation: LocalBotInstallation | null
  configured: boolean
  running: boolean
  snowluma?: LocalSnowLumaState
  problem?: string
}
export interface LocalBotConfiguration {
  directory: string
  port: number
  characterName: string
  personName: string
  sandboxProfile: SandboxProfile
  model?: {
    protocol: 'chat_completions' | 'responses' | 'anthropic_messages' | 'gemini'
    base_url: string
    api_key: string
    model: string
    provider?: string
  }
}
export interface ExistingSnowLuma {
  project: string
  containerId: string
}
export interface ExistingSnowLumaControl {
  containerId: string
  action: Exclude<import('./snowluma').SnowLumaAction, 'disable'>
}
export interface LocalBotBridge {
  existingSnowLuma(
    id: string,
    control?: ExistingSnowLumaControl,
  ): Promise<ApiReply<ExistingSnowLuma | null>>
  presets(): Promise<ApiReply<ProviderPreset[]>>
  state(): Promise<ApiReply<LocalBotState>>
  chooseDirectory(): Promise<ApiReply<string | null>>
  deploy(configuration: LocalBotConfiguration): Promise<ApiReply<Connection>>
  start(): Promise<ApiReply<LocalBotState>>
  stop(): Promise<ApiReply<LocalBotState>>
  connect(): Promise<ApiReply<Connection>>
  enableSnowLuma(image: string): Promise<ApiReply<LocalBotState>>
  startSnowLuma(): Promise<ApiReply<LocalBotState>>
  stopSnowLuma(): Promise<ApiReply<LocalBotState>>
  restartSnowLuma(): Promise<ApiReply<LocalBotState>>
  disableSnowLuma(): Promise<ApiReply<LocalBotState>>
  onProgress(callback: (message: string) => void): () => void
}
