import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { applyLanguage } from '../../src/renderer/i18n'
import { PluginSettings } from '../../src/renderer/views/PluginSettings'
import '../../src/renderer/tokens.css'
import '../../src/renderer/materials/materials.css'

const params = new URLSearchParams(location.search)
applyLanguage('en')
const call = (window as unknown as { pluginCall: (...args: unknown[]) => Promise<unknown> })
  .pluginCall
const plugins = Object.fromEntries(
  ['list', 'read', 'save', 'receipt'].map((method) => [
    method,
    (...args: unknown[]) => call(method, ...args),
  ]),
)
const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
Object.assign(window, {
  yuki: { client: { plugins } },
  hasPluginData: () =>
    cache
      .getQueryCache()
      .getAll()
      .some((query) => query.state.data !== undefined),
})
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={cache}>
    <PluginSettings
      id={params.get('id')!}
      name={params.get('name')!}
      administrator={params.has('visitor') ? undefined : params.get('person')!}
    />
  </QueryClientProvider>,
)
