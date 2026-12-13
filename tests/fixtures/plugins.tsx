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
Object.assign(window, { yuki: { client: { plugins } } })
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <PluginSettings
      id={params.get('id')!}
      name={params.get('name')!}
      administrator={params.has('visitor') ? undefined : params.get('person')!}
    />
  </QueryClientProvider>,
)
