import type { ApiReply } from './api'
import type { ManagedResult, ManagedState, ManagedTarget } from './managed-updates'

export interface ServerBuild {
  version: string
  api: number
  schema: string
  image: string
  imageId?: string
  managerMatches?: boolean
  needsSnowLumaImage?: boolean
  revision?: string
  connectorProtocol?: number
  minConnectorProtocol?: number
}

export interface ServerRelease {
  version: string
  apiRevision: number
  schema: string
  previousRevision?: string
  installerSha256: string
  bundleSha256: string
  revision?: string
  connectorProtocol?: number
  minConnectorProtocol?: number
  connectorVersion?: string
  packagedConnectorProtocol?: number
  pluginApi?: string
}

export interface ServerFiles {
  installer: string
  bundle: string
  image: string
}

export type ServerUpdateState = {
  channel: 'local' | 'ssh' | 'manual'
  running?: ServerBuild
  lastVerified?: ServerBuild
  target: ServerRelease
  desktopRequired?: string
  bundledVersion: string
  latest?: string
  installedProtocol?: number
  checkFailed?: boolean
  problem?: string
  action: 'upgrade' | 'manual' | 'current' | 'ahead' | 'different' | 'unknown'
  busy: boolean
  supportsManagedUpdates?: boolean
  managed?: ManagedState
}

export interface ServerUpdateBridge {
  inspect(id: string, check?: boolean): Promise<ApiReply<ServerUpdateState>>
  apply(id: string, version: string): Promise<ApiReply<ServerUpdateState>>
  preview(id: string): Promise<ApiReply<ManagedTarget[]>>
  applyAll(id: string, references: string[]): Promise<ApiReply<ManagedResult[]>>
  allow(id: string, enabled: boolean): Promise<ApiReply<ManagedState>>
}
