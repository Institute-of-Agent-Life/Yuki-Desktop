import type { components } from './admin-contract.gen'
import type { ApiReply } from './api'

export type PluginSave = components['schemas']['ConfigBody']
export type PluginScope = Pick<PluginSave, 'scope_type'> & { owner_id: string | null }
export type PluginResult = components['schemas']['ModelControlResult']
export type PluginReceipt = components['schemas']['OperationRef'] & {
  result_resource_id: string | null
  result_revision: number | null
  expected_revision: number
}
export interface Plugin {
  plugin_id: string
  name: string
  version: string
  status: string
  enabled: boolean
  error_category: string | null
}
export interface PluginConfig extends PluginScope {
  plugin_id: string
  revision: number
  valid: boolean
  values: PluginSave['values']
  schema: {
    properties?: Record<string, { type?: string; description?: string; title?: string }>
    required?: string[]
  }
}
export interface PluginsBridge {
  list(id: string): Promise<ApiReply<Plugin[]>>
  read(id: string, plugin: string, scope: PluginScope): Promise<ApiReply<PluginConfig>>
  save(id: string, plugin: string, input: PluginSave): Promise<ApiReply<PluginResult>>
  receipt(id: string, request: string): Promise<ApiReply<PluginReceipt>>
}
