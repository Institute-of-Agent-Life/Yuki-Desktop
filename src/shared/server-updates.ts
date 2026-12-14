import type { ApiReply } from './api'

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
}

export interface ServerRelease {
  version: string
  apiRevision: number
  schema: string
  firstSchema: string
  firstApiRevision: number
  firstRevision?: string
  upgradeFrom: string
  installerSha256: string
  bundleSha256: string
  revision?: string
  connectorProtocol?: number
  connectorVersion?: string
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
}

export interface ServerUpdateBridge {
  inspect(id: string, check?: boolean): Promise<ApiReply<ServerUpdateState>>
  apply(id: string, version: string): Promise<ApiReply<ServerUpdateState>>
}
