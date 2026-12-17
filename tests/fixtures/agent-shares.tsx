// Shared agent instances (Client API 18) as the server projects them, behind the real
// Settings view. The bridge here is the server: it keeps the grants, applies each command
// once per request ID and records what the view sent, for the spec to read.
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AgentShares } from '../../src/renderer/views/AgentShares'
import type {
  AgentShareCommand,
  AgentShareRequest,
  AgentShares as Overview,
  ApiRead,
  Connection,
  PublishedAgentShare,
} from '../../src/shared/api'
import '../../src/renderer/tokens.css'
import '../../src/renderer/materials/materials.css'

const params = new URLSearchParams(location.search)
// `revision=17`: a server before sharing; `none=1`: a person with no instance or grant;
// `host=1`: only instances on the owner's own computer (isolation none);
// `refuse=<code>`: the server refuses the first publish; `lost=1`: the first reply of each
// command is lost after the server applied it.
const revision = Number(params.get('revision') ?? 18)
const refuse = params.get('refuse')
const lost = params.has('lost')

const A = 'a0000000-0000-4000-8000-00000000000a'
const B = 'b0000000-0000-4000-8000-00000000000b'
const C = 'c0000000-0000-4000-8000-00000000000c'
const G = '90000000-0000-4000-8000-000000000001'
const GRANT = 'e0000000-0000-4000-8000-000000000001'
const ENDED = 'e0000000-0000-4000-8000-000000000002'
const dedicated = { isolation: 'container' as const, fingerprint: 'f'.repeat(64) }
const group = { space_binding_id: G, platform: 'qq', external_id: '100200' }
const scope = { write_paths: ['/work'], network: false, commands: ['pytest'] }

const published: PublishedAgentShare[] = [
  {
    id: GRANT,
    label: '容器裡的 Codex',
    state: 'active',
    scope,
    environment: dedicated,
    group,
    created_at: '2026-12-17T01:00:00Z',
    revoked_at: null,
    instance_id: '5a1f0000-0000-5000-8000-000000000001',
    grantee: { person_id: B, name: '成員 B' },
    operations: [
      {
        operation_id: 'op-running',
        action: 'prompt',
        created_at: '2026-12-17T01:05:00Z',
        pending: true,
        status: 'running',
        executed: null,
        detached: false,
      },
      {
        operation_id: 'op-queued',
        action: 'queue',
        created_at: '2026-12-17T01:06:00Z',
        pending: null,
        status: null,
        executed: null,
        detached: false,
      },
      {
        operation_id: 'op-ended',
        action: 'prompt',
        created_at: '2026-12-17T01:00:30Z',
        pending: false,
        status: 'completed',
        executed: true,
        detached: false,
      },
    ],
  },
  {
    id: ENDED,
    label: '舊的共享',
    state: 'environment_changed',
    scope,
    environment: dedicated,
    group,
    created_at: '2026-12-16T01:00:00Z',
    revoked_at: null,
    instance_id: '5a1f0000-0000-5000-8000-000000000002',
    grantee: { person_id: C, name: '成員 C' },
    operations: [],
  },
]
const overview: Overview = params.has('none')
  ? { published: [], received: [], instances: [], groups: [] }
  : {
      published: params.has('host') ? [] : published,
      received: params.has('host')
        ? []
        : [
            {
              id: 'e0000000-0000-4000-8000-000000000003',
              label: 'C 的測試機',
              state: 'active',
              scope: { write_paths: [], network: true, commands: [] },
              environment: { isolation: 'vm', fingerprint: 'e'.repeat(64) },
              group,
              created_at: '2026-12-17T02:00:00Z',
              revoked_at: null,
              provider: '成員 C',
            },
          ],
      instances: [
        {
          instance_id: '5a1f0000-0000-5000-8000-000000000001',
          label: '容器裡的 Codex',
          driver: 'codex',
          device: { id: 'device-1', label: '共享容器' },
          environment: { isolation: 'container', dedicated: true },
          shareable: !params.has('host'),
        },
        {
          instance_id: '5a1f0000-0000-5000-8000-000000000003',
          label: '本機 Claude Code',
          driver: 'claude',
          device: { id: 'device-2', label: 'A 的 MacBook' },
          environment: { isolation: 'none', dedicated: false },
          shareable: false,
        },
      ],
      groups: [
        {
          ...group,
          members: [
            { person_id: A, name: '機主 A' },
            { person_id: B, name: '成員 B' },
            { person_id: C, name: '成員 C' },
          ],
        },
      ],
    }
let requests: AgentShareRequest[] = params.has('none')
  ? []
  : [
      {
        permission_id: '41',
        grant_id: GRANT,
        grant_label: '容器裡的 Codex',
        grantee: '成員 B',
        operation_id: 'op-running',
        tool: 'edit',
        request: { message: '修改 /work/app.py' },
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject once', kind: 'reject_once' },
        ],
        received_at: '2026-12-17T01:05:30Z',
      },
    ]

// What the view did and what the server applied, read by the spec.
const calls = {
  reads: [] as string[],
  commands: [] as AgentShareCommand[],
  applied: [] as string[],
}
const seen = new Map<string, string>()
const lostOnce = new Set<string>()
let refused = false
function apply(command: AgentShareCommand) {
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
  if (command.action === 'revoke') {
    const share = overview.published.find((item) => item.id === command.grantId)!
    share.state = 'revoked'
    share.revoked_at = '2026-12-17T03:00:00Z'
    if (command.stop) for (const run of share.operations) run.detached = true
    requests = requests.filter((item) => item.grant_id !== command.grantId)
  } else if (command.action === 'stop') {
    const share = overview.published.find((item) => item.id === command.grantId)!
    for (const run of share.operations)
      if (!command.operationId || run.operation_id === command.operationId) run.pending = false
  } else if (command.action === 'answer') {
    if (!requests.some((item) => item.permission_id === command.permissionId))
      return { ok: false, code: 'request_already_answered' } as const
    requests = requests.filter((item) => item.permission_id !== command.permissionId)
  } else {
    overview.published.push({
      id: 'e0000000-0000-4000-8000-000000000009',
      label: command.label,
      state: 'active',
      scope: command.scope,
      environment: dedicated,
      group,
      created_at: '2026-12-17T04:00:00Z',
      revoked_at: null,
      instance_id: command.instanceId,
      grantee: {
        person_id: command.granteePersonId,
        name: command.granteePersonId === B ? '成員 B' : '成員 C',
      },
      operations: [],
    })
  }
  return null
}
const hints = new Set<(character: string, kind: string, data: unknown) => void>()
Object.assign(window, {
  __calls: calls,
  // The grantee's run raises another approval; the server's stream says `refresh`.
  __newApproval: () => {
    requests = [
      ...requests,
      {
        permission_id: '42',
        grant_id: GRANT,
        grant_label: '容器裡的 Codex',
        grantee: '成員 B',
        operation_id: 'op-queued',
        tool: 'Bash',
        request: { command: 'pytest -q' },
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        received_at: '2026-12-17T01:07:00Z',
      },
    ]
    for (const listener of hints) listener('role', 'refresh', {})
  },
  // Someone else answered the approval first (another device, or the request ended).
  __answeredElsewhere: () => {
    requests = []
  },
  yuki: {
    client: {
      onHint: (listener: (character: string, kind: string, data: unknown) => void) => {
        hints.add(listener)
        return () => hints.delete(listener)
      },
      read: async (_id: string, route: ApiRead) => {
        calls.reads.push(route.kind)
        if (route.kind === 'agent-shares')
          return {
            ok: true,
            value:
              revision < 18
                ? { published: [], received: [], instances: [], groups: [] }
                : structuredClone(overview),
          }
        if (route.kind === 'agent-share-requests')
          return { ok: true, value: { requests: revision < 18 ? [] : structuredClone(requests) } }
        throw Error(`unexpected route ${route.kind}`)
      },
      agentShare: async (_id: string, command: AgentShareCommand) => {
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
    <main data-testid="shares" style={{ maxWidth: 760, margin: '24px auto' }}>
      <AgentShares connection={connection} />
    </main>
  </QueryClientProvider>,
)
