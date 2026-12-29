import { useSessionReads } from '../state/workspace'
// Delegations and observations (Client API 14): Works a native agent executes on one of the
// person's devices, with no Yuki loop. They are read, cancelled and answered as Works.
import { useEffect } from 'react'
import { refreshExact } from '../queries/refresh'
import { answer, attemptKey, Outcome, useAttempts } from './NativeAnswer'
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import type { DelegationPage, DelegationRequest, Work } from '../../shared/api'
import type { ConnectorDevice, ConnectorOperation } from '../../shared/connector'
import { Banner, Button, Sheet, StatusPill, type Status } from '../components/Controls'
import { unwrap } from '../queries/client'
import { useDisplayTime } from '../state/time'
import { formatDateTime } from '../../shared/time'
import { useTranslation } from '../i18n'
import { NativeRequest } from './NativeRequest'
import styles from './Works.module.css'

type T = TFunction<['works', 'common']>
type Delegation = NonNullable<Work['delegation']>
type Runs = Work & { delegation: Delegation }
const live: Record<string, [Status, 'running' | 'waiting' | 'unknown']> = {
  running: ['running', 'running'],
  waiting: ['waiting', 'waiting'],
  unknown: ['unknown', 'unknown'],
}
const ended: Record<string, [Status, 'completed' | 'failed' | 'cancelled']> = {
  completed: ['done', 'completed'],
  failed: ['failed', 'failed'],
  cancelled: ['offline', 'cancelled'],
}
/** The record's settled state (Yuki's settlement of native facts, not a native string). */
export function delegationState(t: T, delegation: Pick<Delegation, 'state'>): [Status, string] {
  const running = live[delegation.state]
  if (running) return [running[0], t(`works:delegation.state.${running[1]}`)]
  const done = ended[delegation.state]
  // A state newer than this app shows the server's own word.
  return done ? [done[0], t(`works:state.${done[1]}`)] : ['unknown', delegation.state]
}
export const relationshipLabel = (t: T, delegation: Delegation) =>
  t(
    delegation.relationship === 'observe'
      ? 'works:delegation.relationship.observe'
      : delegation.relationship === 'takeover'
        ? 'works:delegation.relationship.takeover'
        : 'works:delegation.relationship.delegate',
  )
export const agentName = (delegation: Delegation) =>
  delegation.executor.label ?? delegation.executor.agent ?? ''
const reasons = ['device_offline', 'executor_lost'] as const
/** The record's state in this app's words; the server's own status line is its language. */
export function delegationStatus(t: T, work: Runs) {
  const delegation = work.delegation,
    agent = agentName(delegation),
    state = delegation.state
  if (delegation.relationship === 'observe' && live[state])
    return t('works:delegation.status.observe', { agent })
  // Only the server sees the device receipt and any progress after cancellation.
  if (state === 'cancelled' && delegation.relationship !== 'observe' && delegation.status_line)
    return delegation.status_line
  if (state === 'unknown') {
    const reason = reasons.find((item) => item === work.reason)
    return reason
      ? t('works:delegation.status.unknownReason', {
          agent,
          reason: t(`works:delegation.reason.${reason}`),
        })
      : t('works:delegation.status.unknown', { agent })
  }
  const named = (['running', 'waiting', 'completed', 'failed', 'cancelled'] as const).find(
    (item) => item === state,
  )
  if (named) return t(`works:delegation.status.${named}`, { agent })
  return t('works:delegation.status.other', { agent, state })
}
/** Cancelling a delegation requests a stop; cancelling an observation only stops it. */
export const observes = (work: Work) => work.delegation?.relationship === 'observe'
export const isDelegation = (work: Work): work is Runs => !!work.delegation

/** Delegation records and the device directory have their own cache keys: the palette
 * reads every `[id, 'works', …]` entry as a page of root Works. */
export function refreshDelegations(query: QueryClient, id: string) {
  refreshExact(query, [id, 'delegations', 'active'], [id, 'agent-devices'])
}
/** Every delegation and observation of this person, on all their devices. */
export function useDelegations(id: string) {
  return useQuery({
    ...useSessionReads(),
    queryKey: [id, 'delegations', 'active'],
    queryFn: () =>
      window.yuki.client
        .read<DelegationPage>(id, { kind: 'delegations', group: 'active' })
        .then(unwrap)
        .then((page) => page.delegations.filter(isDelegation)),
  })
}
export function useAgentDevices(id: string) {
  return useQuery({
    ...useSessionReads(),
    queryKey: [id, 'agent-devices'],
    queryFn: () => window.yuki.connector.devices(id).then(unwrap),
  })
}

export function DelegationRow({
  work,
  selected,
  open,
  cancel,
}: {
  work: Runs
  selected?: string
  open(workId: string): void
  cancel(work: Work): void
}) {
  const { t } = useTranslation(['works', 'common'])
  const { zone, locale } = useDisplayTime()
  const [status, label] = delegationState(t, work.delegation)
  const line = t('works:delegation.line', {
    relationship: relationshipLabel(t, work.delegation),
    status: delegationStatus(t, work),
  })
  return (
    <div className={styles.delegation} data-delegation={work.work_id}>
      <button
        className={styles.row}
        aria-current={selected === work.work_id ? 'true' : undefined}
        onClick={() => open(work.work_id)}
      >
        <span className={styles.state}>
          <StatusPill status={status}>{label}</StatusPill>
        </span>
        <span className={styles.goal} title={work.goal}>
          {work.goal}
        </span>
        <small title={line}>{line}</small>
        <time>{formatDateTime(work.updated_at, zone, locale)}</time>
      </button>
      <Button onClick={() => cancel(work)}>
        {t(observes(work) ? 'works:delegation.stop' : 'works:delegation.cancel')}
      </Button>
    </div>
  )
}

/** What each of the person's devices runs now: facts only, never a limit. */
export function DeviceRuns({
  works,
  devices,
  selected,
  open,
  cancel,
}: {
  works: Runs[]
  devices: ConnectorDevice[]
  selected?: string
  open(workId: string): void
  cancel(work: Work): void
}) {
  const { t } = useTranslation(['works', 'common'])
  const place = (work: Runs) => work.delegation.executor.device_id ?? ''
  const ids = [...new Set([...devices.map((device) => device.id), ...works.map(place)])]
  return (
    <section aria-label={t('works:delegation.devices')} data-frost-children>
      <h3>{t('works:delegation.devices')}</h3>
      {ids.map((deviceId) => {
        const device = devices.find((item) => item.id === deviceId)
        const runs = works.filter((work) => place(work) === deviceId)
        const count = (state: string) =>
          runs.filter((work) => work.delegation.state === state).length
        const label = device?.label ?? (deviceId || t('works:delegation.unknownDevice'))
        return (
          <div key={deviceId} role="group" aria-label={label} className={styles.device}>
            <header>
              <h4>{label}</h4>
              <small>
                {device
                  ? t(device.online ? 'works:delegation.online' : 'works:delegation.offline')
                  : t('works:delegation.unlisted')}
              </small>
              <small>
                {t('works:delegation.counts', {
                  running: count('running'),
                  waiting: count('waiting'),
                  unknown: count('unknown'),
                })}
              </small>
            </header>
            {runs.length ? (
              runs.map((work) => (
                <DelegationRow
                  key={work.work_id}
                  work={work}
                  selected={selected}
                  open={open}
                  cancel={cancel}
                />
              ))
            ) : (
              <p className={styles.secondary}>{t('works:delegation.idle')}</p>
            )}
          </div>
        )
      })}
    </section>
  )
}

export function AnsweredRequests({
  id,
  workId,
  pending,
}: {
  id: string
  workId?: string
  pending: Set<string>
}) {
  return Object.entries(useAttempts(id))
    .filter(
      ([key, attempt]) =>
        attempt.workId && (!workId || workId === attempt.workId) && !pending.has(key),
    )
    .map(([key, attempt]) => <Outcome key={key} attempt={attempt} />)
}
export const useAnswered = (id: string) =>
  Object.values(useAttempts(id)).some((item) => !!item.workId)
function targetOf(id: string, work: Runs, item: DelegationRequest) {
  return {
    id,
    workId: work.work_id,
    permission: item.permission_id,
    operationId: item.operation_id,
    agent: agentName(work.delegation),
  }
}
export const pendingKeys = (id: string, works: Runs[]) =>
  new Set(
    works.flatMap((work) =>
      work.delegation.pending.map((item) => attemptKey(targetOf(id, work, item))),
    ),
  )

/** One pending native request of a delegation: the request's own options, answered once. */
export function PendingRequest({
  id,
  work,
  item,
}: {
  id: string
  work: Runs
  item: DelegationRequest
}) {
  const { t } = useTranslation(['works', 'common'])
  const query = useQueryClient()
  const target = targetOf(id, work, item)
  const attempt = useAttempts(id)[attemptKey(target)]
  const agent = agentName(work.delegation)
  // The original native event carries the full request (questions, decisions); its
  // permission ID is the event's cursor, so the page after the previous cursor starts with it.
  const original = useQuery({
    queryKey: [id, 'native-request', item.operation_id, item.permission_id],
    queryFn: async () => {
      const operation = unwrap(
        await window.yuki.connector.operation(
          id,
          item.operation_id!,
          Number(item.permission_id) - 1,
        ),
      )
      return operation.events?.find((event) => event.permission_id === item.permission_id) ?? null
    },
    enabled: useSessionReads().enabled && !!item.operation_id,
  })
  const event: NonNullable<ConnectorOperation['events']>[number] = (original.isError
    ? undefined
    : original.data) ?? {
    cursor: Number(item.permission_id),
    kind: item.kind,
    permission_id: item.permission_id,
    payload: { tool: item.tool ?? null, options: item.options ?? null },
  }
  const tool = typeof item.tool === 'string' ? item.tool : ''
  return (
    <div className={styles.request} data-native-request={item.permission_id}>
      <p>
        {item.kind === 'question'
          ? t('works:delegation.question', { agent })
          : tool
            ? t('works:delegation.permissionTool', { agent, tool })
            : t('works:delegation.permission', { agent })}
      </p>
      <div className={styles.requestBody}>
        <NativeRequest
          event={event}
          busy={!!attempt?.sending}
          observed={item.answer_at === 'native_terminal'}
          // Only the owner's requests are answerable; any other answer place fails closed.
          onRespond={
            item.answer_at === 'yuki_or_user'
              ? (extra) =>
                  answer(
                    query,
                    target,
                    extra.response
                      ? { response: extra.response }
                      : { optionId: String(extra.option_id) },
                  )
              : undefined
          }
        />
      </div>
      {item.answer_at === 'deny_only' && (
        // A wait no operation received: only its metadata left that computer.
        <>
          <p>{t('works:delegation.denyOnly')}</p>
          <div>
            <Button
              disabled={!!attempt?.sending}
              onClick={() => void answer(query, target, { optionId: 'deny' })}
            >
              {t('works:delegation.deny')}
            </Button>
          </div>
        </>
      )}
      {attempt && <Outcome attempt={attempt} />}
    </div>
  )
}

/** The record itself in its Work detail: who runs it where, and what waits for an answer. */
export function DelegationFacts({
  id,
  work,
  open,
}: {
  id: string
  work: Runs
  open(workId: string): void
}) {
  const { t } = useTranslation(['works', 'common'])
  const { zone, locale } = useDisplayTime()
  const devices = useAgentDevices(id)
  const delegation = work.delegation
  const deviceId = delegation.executor.device_id
  const device = devices.data?.find((item) => item.id === deviceId)
  return (
    <section className={styles.delegationFacts} aria-label={relationshipLabel(t, delegation)}>
      <h3>{relationshipLabel(t, delegation)}</h3>
      <p>{delegationStatus(t, work)}</p>
      <p className={styles.secondary}>
        {t('works:delegation.executor', {
          agent: agentName(delegation),
          device: device?.label ?? (deviceId || t('works:delegation.unknownDevice')),
        })}
        {device &&
          ` · ${t(device.online ? 'works:delegation.online' : 'works:delegation.offline')}`}
      </p>
      {delegation.executor.session && (
        <p className={styles.secondary}>
          {t('works:delegation.session', { id: delegation.executor.session })}
        </p>
      )}
      {delegation.last_event_at && (
        <p className={styles.secondary}>
          {t('works:delegation.lastEvent', {
            time: formatDateTime(delegation.last_event_at, zone, locale),
          })}
        </p>
      )}
      {work.parent_work_id && (
        <Button onClick={() => open(work.parent_work_id!)}>{t('works:delegation.parent')}</Button>
      )}
      {delegation.pending.map((item) => (
        <PendingRequest
          key={attemptKey(targetOf(id, work, item))}
          id={id}
          work={work}
          item={item}
        />
      ))}
      <AnsweredRequests id={id} workId={work.work_id} pending={pendingKeys(id, [work])} />
    </section>
  )
}

/** The original receipt of a native operation a step refers to; answers belong to the
 * delegation that waits for them, so this record has no answer controls. */
export function OperationReceipt({
  id,
  operationId,
  close,
}: {
  id: string
  operationId?: string
  close(): void
}) {
  const { t } = useTranslation(['works', 'connector', 'common'])
  const query = useQueryClient()
  useEffect(() => {
    if (!operationId) return
    return window.yuki.client.onHint((character, kind) => {
      if (
        character === id &&
        ['agent-progress', 'work-projection', 'refresh', 'sync', 'work'].includes(kind)
      )
        refreshExact(query, [id, 'connector-operation', operationId])
    })
  }, [id, operationId, query])
  const detail = useInfiniteQuery({
    queryKey: [id, 'connector-operation', operationId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      window.yuki.connector.operation(id, operationId!, pageParam).then(unwrap),
    getNextPageParam: (page, _pages, cursor) =>
      page.next_cursor !== cursor ? page.next_cursor : undefined,
    enabled: useSessionReads().enabled && !!operationId,
  })
  const pages = detail.isError ? undefined : detail.data?.pages
  const latest = pages?.at(-1)
  return (
    <Sheet
      title={t('works:operation', { id: operationId ?? '' })}
      open={!!operationId}
      width={640}
      onClose={close}
      actions={
        <Button variant="primary" onClick={close}>
          {t('common:action.close')}
        </Button>
      }
    >
      {detail.isPending && <p role="status">{t('connector:tasks.readingReceipt')}</p>}
      {detail.isError && <Banner status="unknown">{detail.error.message}</Banner>}
      {latest && (
        <>
          <p className={styles.secondary}>
            {t('connector:statusLine', { status: latest.status })}
            {' · '}
            {t('connector:tasks.sessionOf', {
              id: latest.session_id ?? t('connector:tasks.unknownId'),
            })}
          </p>
          {pages!
            .flatMap((page) => page.events ?? [])
            .map((event) => (
              <NativeRequest key={event.cursor} event={event} />
            ))}
          {detail.hasNextPage && (
            <Button loading={detail.isFetchingNextPage} onClick={() => void detail.fetchNextPage()}>
              {t('connector:tasks.moreProgress')}
            </Button>
          )}
        </>
      )}
    </Sheet>
  )
}
