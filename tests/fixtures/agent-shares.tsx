// Agents granted to other people (Client API 19) as the server projects them, behind the real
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
// `revision=18`: a server whose shares were bound to groups and scopes, which the app reads as
// none; `none=1`: a person with no instance or grant; `refuse=<code>`: the server refuses the
// first grant; `lost=1`: the first reply of each command is lost after the server applied it;
// `legacy=1`: the projections also carry the fields revision 18 had (group, scope, environment,
// shareable, groups), which the view must not show.
const revision = Number(params.get('revision') ?? 19)
const refuse = params.get('refuse')
const lost = params.has('lost')
const empty = { published: [], received: [], instances: [], candidates: [] }

const A = 'a0000000-0000-4000-8000-00000000000a'
const B = 'b0000000-0000-4000-8000-00000000000b'
const C = 'c0000000-0000-4000-8000-00000000000c'
const GRANT = 'e0000000-0000-4000-8000-000000000001'
const ENDED = 'e0000000-0000-4000-8000-000000000002'
const CODEX = '5a1f0000-0000-5000-8000-000000000001'
const CLAUDE = '5a1f0000-0000-5000-8000-000000000003'
const names: Record<string, string> = { [A]: '機主 A', [B]: '成員 B', [C]: '成員 C' }
const legacy = params.has('legacy')
  ? {
      scope: { write_paths: ['/legacy-path'], network: true, commands: ['legacy-command'] },
      environment: { isolation: 'container', fingerprint: 'f'.repeat(64) },
      group: { space_binding_id: 'g', platform: 'qq', external_id: '100200' },
    }
  : {}

const published: PublishedAgentShare[] = [
  {
    ...legacy,
    id: GRANT,
    label: '給 B 的 Codex',
    driver: 'codex',
    state: 'active',
    created_at: '2026-12-17T01:00:00Z',
    revoked_at: null,
    instance_id: CODEX,
    grantee: { person_id: B, name: '成員 B' },
    operations: [
      {
        operation_id: 'op-ended',
        action: 'prompt',
        created_at: '2026-12-17T01:00:30Z',
        pending: false,
        status: 'completed',
        executed: true,
        detached: false,
      },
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
    ],
  },
  {
    ...legacy,
    id: ENDED,
    label: '舊的授權',
    driver: 'claude',
    state: 'instance_removed',
    created_at: '2026-12-16T01:00:00Z',
    revoked_at: null,
    instance_id: '5a1f0000-0000-5000-8000-000000000002',
    grantee: { person_id: C, name: '成員 C' },
    operations: [],
  },
]
const overview: Overview = params.has('none')
  ? structuredClone(empty)
  : {
      ...(legacy.group ? { groups: [{ ...legacy.group, members: [] }] } : {}),
      published,
      received: [
        {
          ...legacy,
          id: 'e0000000-0000-4000-8000-000000000003',
          label: 'C 的 Claude Code',
          driver: 'claude',
          state: 'active',
          created_at: '2026-12-17T02:00:00Z',
          revoked_at: null,
          provider: '成員 C',
        },
      ],
      // Both run on the owner's own computer: before revision 19 neither could be shared.
      instances: [
        {
          ...(legacy.environment ? { environment: { isolation: 'none' }, shareable: false } : {}),
          instance_id: CODEX,
          label: '本機 Codex',
          driver: 'codex',
          device: { id: 'device-1', label: 'A 的 MacBook' },
        },
        {
          instance_id: CLAUDE,
          label: '本機 Claude Code',
          driver: 'claude',
          device: { id: 'device-1', label: 'A 的 MacBook' },
        },
      ],
      // The server lists people seen in the owner's groups, never the owner.
      candidates: [
        { person_id: B, name: '成員 B' },
        { person_id: C, name: '成員 C' },
      ],
    }
let requests: AgentShareRequest[] = params.has('none')
  ? []
  : [
      {
        permission_id: '41',
        grant_id: GRANT,
        grant_label: '給 B 的 Codex',
        grantee: '成員 B',
        operation_id: 'op-running',
        tool: 'edit',
        request: { message: '修改 app.py' },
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
    const instance = overview.instances.find((item) => item.instance_id === command.instanceId)!
    overview.published.unshift({
      id: 'e0000000-0000-4000-8000-000000000009',
      label: command.label,
      driver: instance.driver,
      state: 'active',
      created_at: '2026-12-17T04:00:00Z',
      revoked_at: null,
      instance_id: command.instanceId,
      grantee: {
        person_id: command.granteePersonId,
        name: names[command.granteePersonId] ?? null,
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
  __newApproval: (kind = 'refresh', data: unknown = {}) => {
    requests = [
      ...requests,
      {
        permission_id: '42',
        grant_id: GRANT,
        grant_label: '給 B 的 Codex',
        grantee: '成員 B',
        operation_id: 'op-queued',
        tool: 'Bash',
        request: { command: 'pytest -q' },
        options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
        received_at: '2026-12-17T01:07:00Z',
      },
    ]
    for (const listener of hints) listener('role', kind, data)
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
        // As the main process answers for a server before Client API 19 (unit-tested there).
        if (route.kind === 'answer-receipt') {
          const original = calls.commands.find(
            (item) =>
              item.requestId === route.requestId &&
              item.action === 'answer' &&
              !route.workId &&
              item.permissionId === route.permissionId,
          )
          return original && params.get('answer') === 'lost'
            ? { ok: true, value: { settlement: 'submitted' } }
            : { ok: false, code: 'not_found' }
        }
        if (route.kind === 'agent-shares')
          return { ok: true, value: revision < 19 ? empty : structuredClone(overview) }
        if (route.kind === 'agent-share-requests')
          return { ok: true, value: { requests: revision < 19 ? [] : structuredClone(requests) } }
        throw Error(`unexpected route ${route.kind}`)
      },
      agentShare: async (_id: string, command: AgentShareCommand) => {
        calls.commands.push(command)
        const state = params.get('answer')
        if (command.action === 'answer' && state && state !== 'lost')
          return {
            ok: true,
            value: {
              operation_id: 'answer-1',
              permission_id: command.permissionId,
              status: state,
              error: state === 'failed' ? { code: 'denied' } : null,
            },
          }
        const failure = apply(command)
        if (failure) return failure
        if (command.action === 'answer' && state === 'lost')
          return { ok: false, code: 'transport_unknown' }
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
