// Computers opened to other people (Client API 20) as the server projects them, behind the real
// Settings → This Computer page. The bridge here is the server: it keeps the grants of computers
// and, apart from them, one grant of an agent, applies each command once per request ID and
// records what the page sent, for the spec to read.
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Settings } from '../../src/renderer/views/Settings'
import { applyLanguage } from '../../src/renderer/i18n'
import type {
  AgentShareCommand,
  AgentShares,
  ApiRead,
  ComputerAccess,
  ComputerAccessCommand,
  Connection,
  PublishedComputerAccess,
} from '../../src/shared/api'
import type { ConnectorAvailableState } from '../../src/shared/connector'
import { defaultPreferences } from '../../src/shared/desktop'
import type { Language } from '../../src/shared/locales'
import appStyles from '../../src/renderer/App.module.css'
import '../../src/renderer/tokens.css'
import '../../src/renderer/materials/materials.css'

const params = new URLSearchParams(location.search)
// `revision=19`: a server that knows only grants of agents, which the app reads as no computers;
// `none=1`: a person with no computer or grant; `refuse=<code>`: the server refuses the first
// grant; `lost=1`: the first reply of each command is lost after the server applied it;
// `connector=<version>`: the Connector on this computer; `other=1`: it is paired with another
// Yuki, so this computer is not among the person's; `theme`, `language`: how the page is shown.
const revision = Number(params.get('revision') ?? 20)
const refuse = params.get('refuse')
const lost = params.has('lost')
const language = (params.get('language') ?? 'zh-Hant') as Language
document.documentElement.dataset.theme = params.get('theme') ?? 'light'
document.documentElement.dataset.platform = 'darwin'
applyLanguage(language)

const A = 'a0000000-0000-4000-8000-00000000000a'
const B = 'b0000000-0000-4000-8000-00000000000b'
const C = 'c0000000-0000-4000-8000-00000000000c'
const LAPTOP = 'd0000000-0000-4000-8000-000000000001'
const DESK = 'd0000000-0000-4000-8000-000000000002'
const names: Record<string, string> = { [B]: '成員 B', [C]: '成員 C' }
const candidates = [B, C].map((person_id) => ({ person_id, name: names[person_id]! }))

const nothing = { published: [], received: [], candidates: [] }
const access: ComputerAccess = params.has('none')
  ? { ...nothing, computers: [] }
  : {
      published: [
        {
          id: 'f0000000-0000-4000-8000-000000000001',
          label: '桌上的電腦',
          access: 'receive_files',
          state: 'active',
          created_at: '2026-12-25T01:00:00Z',
          revoked_at: null,
          device: { id: DESK, label: 'A 的 Mac mini' },
          grantee: { person_id: B, name: '成員 B' },
        },
        {
          id: 'f0000000-0000-4000-8000-000000000002',
          label: '以前的電腦',
          access: 'receive_files',
          state: 'device_revoked',
          created_at: '2026-12-24T01:00:00Z',
          revoked_at: null,
          device: { id: 'd0000000-0000-4000-8000-000000000003', label: 'A 的舊筆電' },
          grantee: { person_id: C, name: '成員 C' },
        },
      ],
      received: [
        {
          id: 'f0000000-0000-4000-8000-000000000003',
          label: 'C 的工作站',
          access: 'receive_files',
          state: 'active',
          created_at: '2026-12-25T02:00:00Z',
          revoked_at: null,
          provider: '成員 C',
        },
      ],
      computers: [
        { id: LAPTOP, label: 'A 的 MacBook' },
        { id: DESK, label: 'A 的 Mac mini' },
      ],
      candidates,
    }
const agents: AgentShares = params.has('none')
  ? { ...nothing, instances: [] }
  : {
      published: [
        {
          id: 'e0000000-0000-4000-8000-000000000001',
          label: '給 B 的 Codex',
          driver: 'codex',
          state: 'active',
          created_at: '2026-12-17T01:00:00Z',
          revoked_at: null,
          instance_id: '5a1f0000-0000-5000-8000-000000000001',
          grantee: { person_id: B, name: '成員 B' },
          operations: [],
        },
      ],
      received: [],
      instances: [
        {
          instance_id: '5a1f0000-0000-5000-8000-000000000001',
          label: '本機 Codex',
          driver: 'codex',
          device: { id: DESK, label: 'A 的 Mac mini' },
        },
      ],
      candidates,
    }
const bundled = '0.10.12'
let connector: ConnectorAvailableState = {
  available: true,
  managed: true,
  paired: true,
  deviceId: params.has('other') ? 'd0000000-0000-4000-8000-000000000009' : LAPTOP,
  server: 'https://yuki.invalid',
  version: params.get('connector') ?? bundled,
  bundledVersion: bundled,
  updateAvailable: (params.get('connector') ?? bundled) !== bundled,
  protocol: 5,
  fullAccess: true,
  computer: { platform: 'darwin', shell: '/bin/zsh' },
  instances: [],
  running: true,
  supervision: { link: 'connected', restarts: 0, restartPending: false },
  admission: { matched: !params.has('other'), connected: true, serverProtocol: 5 },
}

// What the page did and what the server applied, read by the spec.
const calls = {
  reads: [] as string[],
  commands: [] as ComputerAccessCommand[],
  agentCommands: [] as AgentShareCommand[],
  applied: [] as string[],
}
const seen = new Map<string, string>()
const lostOnce = new Set<string>()
let refused = false
const revoke = (grant: PublishedComputerAccess) => {
  grant.state = 'revoked'
  grant.revoked_at = '2026-12-25T03:00:00Z'
}
function apply(command: ComputerAccessCommand) {
  const body = JSON.stringify({ ...command, requestId: undefined })
  // The same request ID is the same command: its receipt again, never a second effect.
  const earlier = seen.get(command.requestId)
  if (earlier !== undefined)
    return earlier === body ? null : ({ ok: false, code: 'idempotency_conflict' } as const)
  if (command.action === 'publish' && refuse && !refused) {
    refused = true
    return { ok: false, code: refuse } as const
  }
  seen.set(command.requestId, body)
  calls.applied.push(command.requestId)
  if (command.action === 'revoke')
    revoke(access.published.find((item) => item.id === command.grantId)!)
  else
    access.published.unshift({
      id: 'f0000000-0000-4000-8000-000000000009',
      label: command.label,
      access: command.access,
      state: 'active',
      created_at: '2026-12-25T04:00:00Z',
      revoked_at: null,
      device: access.computers.find((item) => item.id === command.deviceId)!,
      grantee: {
        person_id: command.granteePersonId,
        name: names[command.granteePersonId] ?? null,
      },
    })
  return null
}
const hints = new Set<(character: string, kind: string, data: unknown) => void>()
Object.assign(window, {
  __calls: calls,
  // The owner revoked the first grant from another of their devices; the stream says `refresh`.
  __revokedElsewhere: () => {
    revoke(access.published[0]!)
    for (const listener of hints) listener('role', 'refresh', {})
  },
  yuki: {
    loginItem: async () => ({ ok: true, value: { enabled: false, available: true, reason: null } }),
    connector: {
      state: async () => ({ ok: true, value: structuredClone(connector) }),
      install: async () => {
        connector = { ...connector, version: bundled, updateAvailable: false }
        return { ok: true, value: structuredClone(connector) }
      },
    },
    client: {
      onHint: (listener: (character: string, kind: string, data: unknown) => void) => {
        hints.add(listener)
        return () => hints.delete(listener)
      },
      read: async (_id: string, route: ApiRead) => {
        calls.reads.push(route.kind)
        // As the main process answers for a server before Client API 20 (unit-tested there).
        if (route.kind === 'computer-access')
          return {
            ok: true,
            value: revision < 20 ? { ...nothing, computers: [] } : structuredClone(access),
          }
        if (route.kind === 'agent-shares') return { ok: true, value: structuredClone(agents) }
        if (route.kind === 'agent-share-requests') return { ok: true, value: { requests: [] } }
        throw Error(`unexpected route ${route.kind}`)
      },
      agentShare: async (_id: string, command: AgentShareCommand) => {
        calls.agentCommands.push(command)
        return { ok: true, value: {} }
      },
      computerAccess: async (_id: string, command: ComputerAccessCommand) => {
        calls.commands.push(command)
        const failure = apply(command)
        if (failure) return failure
        if (lost && !lostOnce.has(command.action)) {
          lostOnce.add(command.action)
          return { ok: false, code: 'transport_unknown' }
        }
        return { ok: true, value: {} }
      },
    },
  },
})

const connection: Connection = {
  characterId: 'role',
  baseUrl: 'https://yuki.invalid',
  name: 'Yuki',
  personId: A,
  bindingId: 'binding',
  conversationId: 'conversation',
  persistentCredentials: false,
  deviceId: 'desktop-device',
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <main className={appStyles.app}>
      <Settings
        boot={{
          nativeMaterial: 'none',
          gpuCompositing: true,
          platform: 'darwin',
          version: 'fixture',
          deviceLabel: 'A 的 MacBook',
          dark: false,
          reducedTransparency: false,
          highContrast: false,
          glassTint: 0.49,
          displayColorSpace: '',
          preferences: defaultPreferences,
          language,
          pairLink: null,
          openTarget: null,
        }}
        category="computer"
        onCategory={() => {}}
        modelPage="connections"
        onModelPage={() => {}}
        connections={[connection]}
        onSelect={() => {}}
        connection={connection}
        preferences={defaultPreferences}
        save={async () => {}}
        back={() => {}}
        onConnection={() => {}}
        about={() => {}}
        onLoggedOut={async () => {}}
        onAddCharacter={() => {}}
        onDeployLocal={() => {}}
        onQQLogin={() => {}}
        onDeployRemote={() => {}}
      />
    </main>
  </QueryClientProvider>,
)
