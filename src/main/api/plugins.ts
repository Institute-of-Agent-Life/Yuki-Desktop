import type {
  Plugin,
  PluginConfig,
  PluginReceipt,
  PluginResult,
  PluginSave,
  PluginScope,
} from '../../shared/plugins'
import type { ApiClient } from './client'

const configuration = (plugin: string) => `plugins/${encodeURIComponent(plugin)}/configuration`

/** The authenticated administrator's configuration endpoints, independent of the connector. */
export class PluginAdmin {
  constructor(private readonly api: ApiClient) {}
  list() {
    return this.api.get<Plugin[]>('plugins')
  }
  read(plugin: string, scope: PluginScope) {
    const query = new URLSearchParams({ scope_type: scope.scope_type })
    if (scope.owner_id !== null) query.set('owner_id', scope.owner_id)
    return this.api.get<PluginConfig>(`${configuration(plugin)}?${query}`)
  }
  save(plugin: string, input: PluginSave) {
    return this.api.post<PluginResult>(configuration(plugin), input)
  }
  receipt(request: string) {
    return this.api.get<PluginReceipt>(`operations/${encodeURIComponent(request)}`)
  }
}
