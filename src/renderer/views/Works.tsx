import { memo, useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CircleHelp, File, X } from 'lucide-react'
import type {
  ArtifactSource,
  EventWorkCard,
  Work,
  WorkCommandItem,
  WorkDraftQuestion,
  WorkQuestionDraft,
  WorkPage,
  WorkSteps,
} from '../../shared/api'
import { states } from './work-state'
import { normalizeMessageText } from '../../shared/message'
import { Composer } from '../components/Composer'
import { WorkCard, StepRow, middleTruncate } from '../components/Content'
import {
  Banner,
  Button,
  Disclosure,
  EmptyState,
  IconButton,
  Segmented,
  Sheet,
  StatusPill,
  TextArea,
  type Status,
} from '../components/Controls'
import { hidesPrivateData, problemText, unwrap } from '../queries/client'
import { receiptChanged } from '../../shared/sync'
import { refreshExact, useRefresh } from '../queries/refresh'
import { useWorkspace, useSessionReads } from '../state/workspace'
import styles from './Works.module.css'
import chatStyles from './Conversation.module.css'
import { Markdown } from '../text/RichMarkdown'
import { formatDateTime } from '../../shared/time'
import type { Language } from '../../shared/locales'
import type { Source } from '../../shared/locales/types'
import type { DisplayTimeZone } from '../../shared/desktop'
import { useDisplayTime } from '../state/time'
import type { TFunction } from 'i18next'
import { useTranslation } from '../i18n'
import {
  AnsweredRequests,
  DelegationFacts,
  DeviceRuns,
  OperationReceipt,
  PendingRequest,
  agentName,
  delegationState,
  delegationStatus,
  isDelegation,
  observes,
  pendingKeys,
  refreshDelegations,
  useAgentDevices,
  useAnswered,
  useDelegations,
} from './Delegations'

type T = TFunction<['works', 'common']>
const terminal = (work: Pick<Work, 'state'>) =>
  ['completed', 'failed', 'cancelled'].includes(work.state)
const read = <T,>(id: string, route: Parameters<typeof window.yuki.client.read>[1]) =>
  window.yuki.client.read<T>(id, route).then(unwrap)
const stateLabel = (t: T, state: Work['state']) => t(`works:state.${states[state]![1]}`)
const workState = (t: T, work: Work): [Status, string] =>
  work.delegation
    ? delegationState(t, work.delegation)
    : [states[work.state]![0], stateLabel(t, work.state)]
type Step = WorkSteps['steps'][number]
type Action = keyof Source['works']['action']
// Servers before step kinds (API revision 11/12) only send these legacy categories.
const legacyCategories = [
  'terminal',
  'search',
  'web',
  'file',
  'agent',
  'device',
  'memory',
  'message',
  'computer',
  'browser',
  'other',
] as const
const stepLabel = (t: T, step: Step) => {
  let label: string
  if (step.kind) {
    // The server classifies the original call; a kind newer than this app names its tool.
    // Fallbacks carry server strings, so they are never interpolated or nested again.
    const named = step.tool ? t('works:kind.tool', { tool: step.tool }) : t('works:step.other')
    label =
      step.kind === 'tool'
        ? named
        : t(`works:kind.${step.kind}`, { defaultValue: named, skipInterpolation: true })
    if (step.action)
      label += ` · ${t(`works:action.${step.action as Action}`, {
        defaultValue: step.action,
        skipInterpolation: true,
      })}`
  } else {
    label = (legacyCategories as readonly string[]).includes(step.category)
      ? t(`works:step.${step.category as (typeof legacyCategories)[number]}`)
      : step.label
  }
  return step.status === 'recorded' ? t('works:step.recorded', { label }) : label
}
/** Structured facts only (never arguments or results); absent on older servers. */
const stepDetail = (t: T, step: Step) => {
  const detail = step.detail
  if (!detail) return undefined
  const parts: string[] = []
  if (detail.where)
    parts.push(t(detail.where === 'yuki' ? 'works:detail.whereYuki' : 'works:detail.whereDevice'))
  if (detail.exit_code != null) parts.push(t('works:detail.exitCode', { code: detail.exit_code }))
  if (detail.output_lost) parts.push(t('works:detail.outputLost'))
  if (detail.target_kind) parts.push(t(`works:detail.${detail.target_kind}`))
  if (detail.relationship) parts.push(t(`works:delegation.relationship.${detail.relationship}`))
  if (detail.text_delivered != null)
    parts.push(t(detail.text_delivered ? 'works:detail.delivered' : 'works:detail.notDelivered'))
  // The record span is a duration only once the call has its result.
  const seconds = Math.round(detail.record_seconds)
  if (['succeeded', 'failed'].includes(step.status) && seconds >= 1)
    parts.push(
      seconds < 60
        ? t('works:detail.seconds', { seconds })
        : seconds < 3600
          ? t('works:detail.minutes', { minutes: Math.round(seconds / 60) })
          : t('works:detail.hours', { hours: Math.round(seconds / 360) / 10 }),
    )
  return parts.length ? parts.join(' · ') : undefined
}
const time = formatDateTime
const source = (t: T, work: Work) =>
  work.source.platform === 'app'
    ? t('works:source.app')
    : [
        t(work.source.kind === 'group' ? 'works:source.group' : 'works:source.private', {
          platform: work.source.platform?.toUpperCase() ?? t('works:originalEntry'),
        }),
        work.source.display_name,
      ]
        .filter(Boolean)
        .join(' · ')
function waitText(t: T, wait: Work['wait'], zone: DisplayTimeZone, locale: Language): string {
  if (!wait) return ''
  const parts = wait.conditions.map((condition) => {
    if (condition.kind === 'time_due')
      return t('works:wait.until', { time: time(condition.due_at, zone, locale) })
    if (condition.kind === 'conversation') return t('works:wait.message')
    if (condition.kind === 'question') return t('works:wait.question')
    if (condition.kind === 'space') return t('works:wait.space')
    if (condition.kind === 'plugin_event') return t('works:wait.pluginEvent')
    return condition.run_kind === 'terminal'
      ? t('works:wait.terminal')
      : condition.run_kind === 'acp'
        ? t('works:wait.agent')
        : ['wait_control', 'help_request'].includes(condition.run_kind)
          ? t('works:wait.computer')
          : t('works:wait.result')
  })
  const items = parts.slice(0, 2).join(t('works:wait.separator'))
  return [
    parts.length === 1
      ? parts[0]!
      : parts.length > 2
        ? t(wait.mode === 'any' ? 'works:wait.anyMore' : 'works:wait.allMore', {
            items,
            count: parts.length,
          })
        : t(wait.mode === 'any' ? 'works:wait.any' : 'works:wait.all', { items }),
    wait.deadline_at && t('works:wait.deadline', { time: time(wait.deadline_at, zone, locale) }),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function WorkList({
  id,
  selected,
  open,
}: {
  id: string
  selected?: string
  open(workId: string): void
}) {
  const workspace = useWorkspace()
  const { t } = useTranslation(['works', 'common'])
  const { zone, locale, group: dateGroup } = useDisplayTime()
  const [origin, setOrigin] = useState<'all' | 'this_entry' | 'other'>('all')
  const query = useQueryClient()
  const refresh = useRefresh(id)
  const active = useInfiniteQuery({
    ...useSessionReads(),
    queryKey: [id, 'works', 'active', origin],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      read<WorkPage>(id, {
        kind: 'works',
        group: 'active',
        origin,
        ...(pageParam ? { before: pageParam } : {}),
      }),
    getNextPageParam: (page) => page.next_before ?? undefined,
  })
  const ended = useInfiniteQuery({
    ...useSessionReads(),
    queryKey: [id, 'works', 'ended', origin],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      read<WorkPage>(id, {
        kind: 'works',
        group: 'ended',
        origin,
        ...(pageParam ? { before: pageParam } : {}),
      }),
    getNextPageParam: (page) => page.next_before ?? undefined,
  })
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind, data) => {
        if (
          character === id &&
          (kind === 'agent-progress' ||
            kind === 'work-projection' ||
            (kind === 'receipts' && receiptChanged(kind, data, 'approvals')))
        )
          refreshExact(query, [id, 'delegations', 'active'])
        if (character === id && kind === 'work-projection') refresh('works')
        // A general change can also affect the root lists and the device directory.
        if (
          character === id &&
          ['sync', 'refresh', 'work', 'commands', 'computer'].includes(kind)
        ) {
          refresh('works')
          refreshDelegations(query, id)
        }
      }),
    [id, query, refresh],
  )
  // Delegations and observations of all this person's devices (Client API 14).
  const delegations = useDelegations(id)
  const devices = useAgentDevices(id)
  const [cancel, setCancel] = useState<Work | null>(null)
  const failed = active.error ?? ended.error
  const activeWorks = hidesPrivateData(failed)
    ? []
    : unique(active.data?.pages.flatMap((page) => page.works) ?? [])
  const endedWorks = hidesPrivateData(failed)
    ? []
    : unique(ended.data?.pages.flatMap((page) => page.works) ?? [])
  const runs = hidesPrivateData(delegations.error) ? [] : (delegations.data ?? [])
  const asking = runs.filter((work) => work.delegation.pending.length)
  const answered = useAnswered(id)
  const needs = (work: Work) => work.state === 'waiting_user' || work.help_requested
  // Observations are root Works; they are listed by their device, not again in progress.
  const progress = activeWorks.filter((work) => !needs(work) && !work.delegation)
  const rows = (works: Work[]) =>
    works.map((work) => (
      <button
        key={work.work_id}
        className={styles.row}
        title={t('works:doubleClick')}
        aria-current={selected === work.work_id ? 'true' : undefined}
        onClick={() => open(work.work_id)}
        onDoubleClick={() => {
          open(work.work_id)
          workspace.patch({ focusMode: true })
        }}
      >
        <span className={styles.state}>
          <StatusPill status={workState(t, work)[0]}>{workState(t, work)[1]}</StatusPill>
        </span>
        <span className={styles.goal} title={work.goal}>
          {work.goal}
        </span>
        <small title={source(t, work)}>{source(t, work)}</small>
        <time>{time(work.updated_at, zone, locale)}</time>
      </button>
    ))
  const scroll = (element: HTMLDivElement) => {
    if (element.scrollHeight - element.scrollTop - element.clientHeight > 160) return
    if (active.hasNextPage && !active.isFetchingNextPage) void active.fetchNextPage()
    else if (ended.hasNextPage && !ended.isFetchingNextPage) void ended.fetchNextPage()
  }
  return (
    <div
      className={styles.list}
      data-frost-children
      onScroll={(event) => scroll(event.currentTarget)}
    >
      <header data-frost-children>
        <Segmented
          label={t('works:origin')}
          value={origin}
          onChange={setOrigin}
          items={[
            { value: 'all', label: t('works:originAll') },
            { value: 'this_entry', label: t('works:originDesktop') },
            { value: 'other', label: t('works:originOther') },
          ]}
        />
      </header>
      {failed && (
        <Banner status="failed">
          {failed.message}
          <Button
            onClick={() => {
              void active.refetch()
              void ended.refetch()
            }}
          >
            {t('common:action.retry')}
          </Button>
        </Banner>
      )}
      {/* One cause (say the SSH path is gone) is said once, by the list's own banner. */}
      {delegations.error &&
        !hidesPrivateData(delegations.error) &&
        delegations.error.message !== failed?.message && (
          <Banner status="failed">
            {t('works:delegation.unreadable', { problem: delegations.error.message })}
            <Button onClick={() => void delegations.refetch()}>
              {t('works:delegation.reload')}
            </Button>
          </Banner>
        )}
      {(!!activeWorks.filter(needs).length || !!asking.length || answered) && (
        <section aria-label={t('works:needsYou')} data-frost-children>
          <h3>{t('works:needsYou')}</h3>
          {rows(activeWorks.filter(needs))}
          {asking.map((work) =>
            work.delegation.pending.map((item) => (
              <PendingRequest
                key={`${work.work_id}/${item.operation_id}/${item.permission_id}`}
                id={id}
                work={work}
                item={item}
              />
            )),
          )}
          <AnsweredRequests id={id} pending={pendingKeys(id, asking)} />
        </section>
      )}
      {!!runs.length && (
        <DeviceRuns
          works={runs}
          devices={devices.data ?? []}
          selected={selected}
          open={open}
          cancel={setCancel}
        />
      )}
      {!!progress.length && (
        <section aria-label={t('works:inProgress')} data-frost-children>
          <h3>{t('works:inProgress')}</h3>
          {rows(progress)}
        </section>
      )}
      {!!endedWorks.length && (
        <section aria-label={t('works:ended')} data-frost-children>
          <h3>{t('works:ended')}</h3>
          {endedWorks.map((work, index) => (
            <div key={work.work_id} data-frost-children>
              {(!index ||
                dateGroup(work.updated_at) !== dateGroup(endedWorks[index - 1]!.updated_at)) && (
                <h4>{dateGroup(work.updated_at)}</h4>
              )}
              {rows([work])}
            </div>
          ))}
        </section>
      )}
      {active.hasNextPage && (
        <Button loading={active.isFetchingNextPage} onClick={() => void active.fetchNextPage()}>
          {t('works:moreActive')}
        </Button>
      )}
      {ended.hasNextPage && (
        <Button loading={ended.isFetchingNextPage} onClick={() => void ended.fetchNextPage()}>
          {t('works:earlier')}
        </Button>
      )}
      {!active.isPending &&
        !ended.isPending &&
        !failed &&
        !activeWorks.length &&
        !endedWorks.length && (
          <EmptyState heading={t('works:empty')}>{t('works:emptyDescription')}</EmptyState>
        )}
      <CancelWorkSheet id={id} work={cancel} close={() => setCancel(null)} />
    </div>
  )
}

export function WorkDetail({
  id,
  platform,
  workId,
  open,
  replyInChat,
  commandEnter = false,
  artifact,
  computer,
}: {
  id: string
  platform: string
  workId: string
  open(workId: string): void
  replyInChat(work: Work): void
  commandEnter?: boolean
  artifact(source: ArtifactSource): void
  computer?: () => void
}) {
  const { zone, locale } = useDisplayTime()
  const { t } = useTranslation(['works', 'common'])
  const query = useQueryClient(),
    [cancel, setCancel] = useState<Work | null>(null),
    [linkProblem, setLinkProblem] = useState(''),
    [operation, setOperation] = useState<string>()
  const work = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'work', workId],
    queryFn: () => read<Work>(id, { kind: 'work', workId }),
  })
  const steps = useInfiniteQuery({
    ...useSessionReads(),
    queryKey: [id, 'steps', workId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      read<WorkSteps>(id, { kind: 'steps', workId, ...(pageParam ? { after: pageParam } : {}) }),
    getNextPageParam: (page) => page.next_after ?? undefined,
  })
  useEffect(() => {
    void query.invalidateQueries({ queryKey: [id, 'steps', workId] }, { cancelRefetch: false })
  }, [id, workId, query, work.data?.steps_token])
  const commands = useQuery({
    queryKey: [id, 'commands'],
    queryFn: () => window.yuki.client.workCommands(id).then(unwrap),
  })
  const questionDrafts = useQuery({
    queryKey: [id, 'work-question-drafts', workId],
    queryFn: () => window.yuki.client.workQuestionDrafts(id, workId).then(unwrap),
  })
  const allSteps = [
    ...new Map(
      steps.data?.pages.flatMap((page) => page.steps).map((step) => [step.step_id, step]),
    ).values(),
  ]
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind, data) => {
        if (character !== id) return
        const original = data as { work_id?: string }
        const needsSync =
          !work.data ||
          !terminal(work.data) ||
          allSteps.some((step) => ['recorded', 'running'].includes(step.status))
        if (
          (kind === 'sync' && needsSync) ||
          (work.data?.delegation && receiptChanged(kind, data, 'approvals')) ||
          (['work', 'work_steps'].includes(kind) && original.work_id === workId) ||
          kind === 'commands' ||
          kind === 'computer' ||
          kind === 'agent-progress' ||
          kind === 'work-projection' ||
          kind === 'refresh'
        ) {
          refreshExact(query, [id, 'work', workId], [id, 'steps', workId])
        }
        if (kind === 'commands') {
          refreshExact(query, [id, 'commands'], [id, 'work-question-drafts', workId])
        }
      }),
    [id, workId, query, work.data, allSteps],
  )
  const failure = work.error ?? steps.error
  const data = hidesPrivateData(failure) ? undefined : work.data
  const latest = steps.data?.pages.at(-1)
  const refresh = () => {
    void query.invalidateQueries({ queryKey: [id, 'work', workId] })
    void query.invalidateQueries({ queryKey: [id, 'steps', workId] })
    void query.invalidateQueries({ queryKey: [id, 'work-question-drafts', workId] })
  }
  return (
    <div className={styles.detail} data-work-detail data-frost-children>
      {failure && (
        <Banner status="failed">
          {failure.message}
          <Button onClick={refresh}>{t('common:action.retry')}</Button>
        </Banner>
      )}
      {data && (
        <>
          <div className={styles.status}>
            <StatusPill status={workState(t, data)[0]}>{workState(t, data)[1]}</StatusPill>
            {!terminal(data) && (
              <Button variant="destructive" onClick={() => setCancel(data)}>
                {t(
                  observes(data)
                    ? 'works:delegation.stop'
                    : data.delegation
                      ? 'works:delegation.cancel'
                      : 'works:cancelWork',
                )}
              </Button>
            )}
          </div>
          <h2>{data.goal}</h2>
          <p className={styles.secondary}>
            {source(t, data)} ·{' '}
            {t('works:resultTo', {
              target:
                data.result_delivery.platform === 'app'
                  ? t('works:source.app')
                  : `${data.result_delivery.platform?.toUpperCase() ?? t('works:originalEntry')} ${data.result_delivery.display_name}`,
            })}
          </p>
          {data.state === 'suspended' && (
            <Banner>
              {t('works:suspended', { reason: data.reason || t('works:state.paused') })}
            </Banner>
          )}
          {data.wait && <p className={styles.secondary}>{waitText(t, data.wait, zone, locale)}</p>}
          {isDelegation(data) && <DelegationFacts id={id} work={data} open={open} />}
          {data.waiting_question && !terminal(data) && (
            <QuestionBox
              key={`${data.waiting_question.conversation_id}/${data.waiting_question.event_id}`}
              id={id}
              platform={platform}
              work={data}
              question={data.waiting_question}
              done={refresh}
              replyInChat={replyInChat}
              commandEnter={commandEnter}
            />
          )}
          <section>
            <h3>{t('works:steps')}</h3>
            {computer &&
              (data.help_requested ||
                allSteps.some((step) =>
                  ['browser', 'computer'].includes(step.kind ?? step.category),
                )) && <Button onClick={computer}>{t('works:viewOnComputer')}</Button>}
            {allSteps.map((step) => (
              <div key={step.step_id}>
                <StepRow
                  label={stepLabel(t, step)}
                  detail={stepDetail(t, step)}
                  status={
                    step.status === 'succeeded'
                      ? 'done'
                      : step.status === 'failed'
                        ? 'failed'
                        : step.status === 'unknown'
                          ? 'unknown'
                          : step.status === 'recorded'
                            ? 'unknown'
                            : 'running'
                  }
                  time={time(step.updated_at, zone, locale)}
                />
                {/* A step managing this Work itself (e.g. manage_task finish) links nowhere. */}
                {((step.detail?.subtask_id && step.detail.subtask_id !== workId) ||
                  step.detail?.operation_id) && (
                  <div className={styles.stepLinks}>
                    {step.detail.subtask_id && step.detail.subtask_id !== workId && (
                      <SubtaskState id={id} workId={step.detail.subtask_id} open={open} />
                    )}
                    {step.detail.operation_id && (
                      <Button onClick={() => setOperation(step.detail!.operation_id!)}>
                        {t('works:operation', { id: step.detail.operation_id })}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {steps.hasNextPage && (
              <Button loading={steps.isFetchingNextPage} onClick={() => void steps.fetchNextPage()}>
                {t('works:moreSteps')}
              </Button>
            )}
            {allSteps.some((step) => step.status === 'unknown') && (
              <p className={styles.secondary}>{t('works:verifying')}</p>
            )}
          </section>
          {!!latest?.children.length && (
            <section>
              <h3>{t('works:children')}</h3>
              <ul className={styles.children}>
                {latest.children.map((child) => (
                  <li key={child.work_id}>
                    <button onClick={() => open(child.work_id)}>
                      <StatusPill status={states[child.state]![0]}>
                        {stateLabel(t, child.state)}
                      </StatusPill>
                      <ChevronRight size={14} aria-hidden />
                      <span>{child.goal}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!data.results.length && (
            <section>
              <h3>{t('works:results')}</h3>
              {data.results.map((result) => (
                <Markdown
                  key={result.event_id}
                  id={id}
                  text={result.text}
                  className={chatStyles.markdown}
                  onProblem={setLinkProblem}
                />
              ))}
              {linkProblem && <Banner status="failed">{linkProblem}</Banner>}
              <WorkArtifacts work={data} open={artifact} />
            </section>
          )}
          {questionDrafts.error && (
            <Banner status="failed">
              {t('works:draftsUnreadable')}
              <Button onClick={() => void questionDrafts.refetch()}>
                {t('works:reloadDrafts')}
              </Button>
            </Banner>
          )}
          <RetainedAnswers
            drafts={(questionDrafts.data ?? []).filter(
              (draft) =>
                terminal(data) ||
                draft.question.eventId !== data.waiting_question?.event_id ||
                draft.question.conversationId !== data.waiting_question?.conversation_id,
            )}
          />
          {/* A delegation has no Yuki loop to read additions; Yuki directs it from its parent. */}
          {!data.delegation && (
            <WorkReply
              id={id}
              platform={platform}
              work={data}
              done={refresh}
              commandEnter={commandEnter}
              inline
              readOnly={terminal(data)}
            />
          )}
          <Disclosure className={styles.secondary} summary={t('works:usage')}>
            {t('works:usageModels', {
              used: data.budget.models,
              limit: data.budget.model_limit ?? t('works:unlimited'),
            })}{' '}
            ·{' '}
            {data.budget.tool_limit === null
              ? t('works:usageTools', { used: data.budget.tools })
              : t('works:usageToolsLimited', {
                  used: data.budget.tools,
                  limit: data.budget.tool_limit,
                })}
          </Disclosure>
          {(commands.data ?? [])
            .filter(
              (item) => item.command.workId === workId && (item.state !== 'result' || item.problem),
            )
            .map((item) => (
              <CommandStatus key={item.requestId} id={id} item={item} />
            ))}
        </>
      )}
      <CancelWorkSheet id={id} work={cancel} close={() => setCancel(null)} />
      <OperationReceipt id={id} operationId={operation} close={() => setOperation(undefined)} />
    </div>
  )
}

/** The live state of the subtask or delegation a step created or directed: the subtask is a
 * Work, so its own `work` hint refreshes it. */
function SubtaskState({
  id,
  workId,
  open,
}: {
  id: string
  workId: string
  open(workId: string): void
}) {
  const { t } = useTranslation(['works', 'common'])
  const query = useQueryClient()
  const work = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'work', workId],
    queryFn: () => read<Work>(id, { kind: 'work', workId }),
  })
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind, data) => {
        if (
          character === id &&
          // A delegated child can move without a change to the root.
          (kind === 'sync' ||
            kind === 'agent-progress' ||
            kind === 'work-projection' ||
            kind === 'refresh' ||
            (kind === 'work' && (data as { work_id?: string }).work_id === workId))
        )
          refreshExact(query, [id, 'work', workId])
      }),
    [id, workId, query],
  )
  const data = hidesPrivateData(work.error) ? undefined : work.data
  const [status, label]: [Status, string] = data
    ? workState(t, data)
    : ['unknown', t('common:loading')]
  const name = data && isDelegation(data) ? delegationStatus(t, data) : (data?.goal ?? workId)
  return (
    <button
      className={styles.subtask}
      data-subtask={workId}
      aria-label={t('works:subtask', { name, state: label })}
      onClick={() => open(workId)}
    >
      <StatusPill status={status}>{label}</StatusPill>
      <span>{name}</span>
    </button>
  )
}

function RetainedAnswers({ drafts }: { drafts: WorkQuestionDraft[] }) {
  const { t } = useTranslation(['works', 'common'])
  const [problem, setProblem] = useState('')
  if (!drafts.length) return null
  return (
    <section aria-label={t('works:unsentAnswers')} className={styles.retained}>
      <h3>{t('works:unsentAnswers')}</h3>
      <p className={styles.secondary}>{t('works:unsentNote')}</p>
      {drafts.map(({ question, text }, index) => (
        <div
          key={`${question.conversationId}/${question.eventId}`}
          data-question-event={question.eventId}
        >
          <TextArea
            readOnly
            aria-label={t('works:unsentAnswer', { index: index + 1 })}
            value={text}
          />
          <Button
            onClick={() =>
              void window.yuki.client
                .copy(text)
                .then(unwrap)
                .catch((error) => setProblem(error.message))
            }
          >
            {t('works:copyAnswer')}
          </Button>
        </div>
      ))}
      {problem && <Banner status="failed">{problem}</Banner>}
    </section>
  )
}

function QuestionBox({
  id,
  platform,
  work,
  question,
  done,
  replyInChat,
  commandEnter,
}: {
  id: string
  platform: string
  work: Work
  question: NonNullable<Work['waiting_question']>
  done(): void
  replyInChat(work: Work): void
  commandEnter: boolean
}) {
  const { t } = useTranslation(['works', 'common'])
  const [answer, setAnswer] = useState(false),
    [problem, setProblem] = useState(''),
    root = useRef<HTMLDivElement>(null)
  return (
    <div className={styles.question} ref={root}>
      <div className={styles.questionLabel}>
        <CircleHelp size={16} />
        <Markdown
          id={id}
          text={question.text}
          className={chatStyles.markdown}
          onProblem={setProblem}
        />
      </div>
      {problem && <Banner status="failed">{problem}</Banner>}
      {answer ? (
        <WorkReply
          id={id}
          platform={platform}
          work={work}
          done={done}
          commandEnter={commandEnter}
          inline
          autoFocus
          question={{ conversationId: question.conversation_id, eventId: question.event_id }}
          close={() => {
            setAnswer(false)
            requestAnimationFrame(() =>
              root.current?.querySelector<HTMLButtonElement>('button[data-answer]')?.focus(),
            )
          }}
        />
      ) : (
        <div className={styles.questionActions}>
          <Button data-answer onClick={() => setAnswer(true)}>
            {t('works:reply')}
          </Button>
          <Button onClick={() => replyInChat(work)}>{t('works:answerInChat')}</Button>
        </div>
      )}
    </div>
  )
}

export function WorkReply({
  id,
  platform,
  work,
  done,
  close,
  commandEnter = false,
  inline = false,
  autoFocus = false,
  question,
  readOnly = false,
}: {
  id: string
  platform: string
  work: Work
  done(): void
  close?: () => void
  commandEnter?: boolean
  inline?: boolean
  autoFocus?: boolean
  question?: WorkDraftQuestion
  readOnly?: boolean
}) {
  const { t } = useTranslation(['works', 'common'])
  const query = useQueryClient()
  const [draft, setDraft] = useState(''),
    [problem, setProblem] = useState(''),
    [sending, setSending] = useState(false),
    current = useRef('')
  const edited = useRef(0)
  useEffect(() => {
    let active = true
    const version = edited.current
    void window.yuki.client
      .workDraft(id, work.work_id, undefined, question)
      .then(unwrap)
      .then((text) => {
        if (active && edited.current === version) {
          current.current = text
          setDraft(text)
        }
      })
      .catch((error) => {
        if (active) setProblem(error.message)
      })
    return () => {
      active = false
    }
  }, [id, work.work_id, question?.conversationId, question?.eventId])
  const update = (text: string) => {
    edited.current++
    current.current = text
    setDraft(text)
    void window.yuki.client
      .workDraft(id, work.work_id, text, question)
      .then(unwrap)
      .then(() => query.invalidateQueries({ queryKey: [id, 'work-question-drafts', work.work_id] }))
      .catch((error) => setProblem(error.message))
  }
  const submit = async () => {
    const submitted = current.current
    const result = unwrap(
      await window.yuki.client.workCommand(
        id,
        { kind: 'input', workId: work.work_id, text: submitted },
        question,
      ),
    )
    if (result.problem) setProblem(problemText(result.problem))
    if (current.current === submitted) {
      current.current = ''
      setDraft('')
    }
    done()
  }
  const sendInline = async () => {
    if (readOnly || sending || !normalizeMessageText(current.current)) return
    setSending(true)
    setProblem('')
    try {
      await submit()
    } catch {
      setProblem(t('works:notSent'))
    } finally {
      setSending(false)
    }
  }
  if (readOnly && !draft) return null
  return (
    <div data-work-reply className={`${styles.reply} ${inline ? styles.inlineReply : ''}`}>
      {!inline && (
        // On a picture of one's own it lies on frost, as every other block of content.
        <header data-frost>
          <span>{t('works:addTo', { goal: work.goal })}</span>
          {close && (
            <IconButton label={t('works:cancelReply')} onClick={close}>
              <X size={14} />
            </IconButton>
          )}
        </header>
      )}
      {inline ? (
        <>
          {!question && <div className={styles.inputLabel}>{t('works:addition')}</div>}
          <div className={styles.inputRow}>
            <TextArea
              className={styles.inlineField}
              autoFocus={autoFocus}
              aria-label={
                question ? t('works:answerQuestion') : t('works:addTo', { goal: work.goal })
              }
              placeholder={question ? t('works:answerQuestion') : t('works:sendToWork')}
              value={draft}
              readOnly={readOnly}
              onChange={(event) => update(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && close) {
                  event.stopPropagation()
                  close()
                } else if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
                  (!commandEnter || event.metaKey || event.ctrlKey)
                ) {
                  event.preventDefault()
                  void sendInline()
                }
              }}
            />
            {readOnly ? (
              <Button
                aria-label={t('works:copyUnsent')}
                onClick={() =>
                  void window.yuki.client
                    .copy(draft)
                    .then(unwrap)
                    .catch((error) => setProblem(error.message))
                }
              >
                {t('works:copyAddition')}
              </Button>
            ) : (
              <Button
                variant={question ? 'primary' : 'secondary'}
                aria-label={question ? t('works:sendAnswer') : t('works:sendToWork')}
                loading={sending}
                disabled={readOnly || !normalizeMessageText(draft)}
                onClick={() => void sendInline()}
              >
                {question ? t('works:submit') : t('works:send')}
              </Button>
            )}
            {close && (
              <IconButton label={t('works:collapse')} onClick={close}>
                <X size={14} />
              </IconButton>
            )}
          </div>
          {readOnly && <p className={styles.secondary}>{t('works:endedNote')}</p>}
        </>
      ) : (
        <Composer
          name={work.goal}
          platform={platform}
          commandEnter={commandEnter}
          draft={draft}
          onDraft={update}
          onSubmit={submit}
        />
      )}
      {problem && <Banner status="failed">{problem}</Banner>}
    </div>
  )
}
function CommandStatus({ id, item }: { id: string; item: WorkCommandItem }) {
  const { t } = useTranslation(['works', 'common'])
  const [problem, setProblem] = useState(''),
    [busy, setBusy] = useState(false)
  return (
    <div className={styles.command}>
      <span>
        {item.problem
          ? problemText(item.problem)
          : item.state === 'draft'
            ? t('works:sendWhenConnected')
            : t('works:unconfirmed')}
      </span>
      {item.command.kind === 'input' && <p>{item.command.text}</p>}
      {item.state !== 'result' && (
        <Button
          loading={busy}
          onClick={() => {
            setBusy(true)
            void window.yuki.client
              .verifyWorkCommand(id, item.requestId)
              .then(unwrap)
              .catch((error) => setProblem(error.message))
              .finally(() => setBusy(false))
          }}
        >
          {t('works:check')}
        </Button>
      )}
      {problem && <span>{problem}</span>}
    </div>
  )
}
export const ConversationWork = memo(function ConversationWork({
  id,
  work,
  card,
  revision,
  open,
  reply,
}: {
  id: string
  work: Work | string
  card?: EventWorkCard
  revision?: number
  open(workId: string): void
  reply(work: Work): void
}) {
  const { zone, locale } = useDisplayTime()
  const { t } = useTranslation(['works', 'common'])
  const [cancel, setCancel] = useState<Work | null>(null)
  const workId = typeof work === 'string' ? work : work.work_id
  const [following, setFollowing] = useState(false)
  const detail = useQuery({
    queryKey: [id, 'work', workId],
    queryFn: () => read<Work>(id, { kind: 'work', workId }),
    // An event summary never populates the inspector's full response.
    initialData: typeof work === 'string' ? undefined : work,
    enabled: useSessionReads().enabled && (!card || following),
  })
  const query = useQueryClient()
  const outdated = !card && detail.data && revision !== undefined && detail.data.revision < revision
  useEffect(() => {
    if (outdated) refreshExact(query, [id, 'work', workId])
  }, [query, id, workId, outdated, revision])

  // Only roots have live hints. Keep the original child visible even when its
  // parent settles. Pages without a projection still need the old broad read.
  const full = detail.data
  const data = card && (!full || card.revision >= full.revision) ? card : full
  const root = data && ('budget' in data ? data.budget.root_id : data.root_id)
  const delegated = data && ('budget' in data ? data.delegation : data.delegation_state)
  const followsRoot = !data || (root !== workId && (!terminal(data) || !!delegated))
  useEffect(() => {
    if (!followsRoot && !card) return
    return window.yuki.client.onHint((character, kind, hint) => {
      if (character !== id) return
      const changed = kind === 'work' && (hint as { work_id: string }).work_id
      if (card && (changed === workId || (followsRoot && changed === root))) {
        setFollowing(true)
        refreshExact(query, [id, 'work', workId])
      } else if (
        followsRoot &&
        (changed === root ||
          (revision === undefined &&
            ['sync', 'refresh', 'work-projection', 'commands'].includes(kind)))
      )
        refreshExact(query, [id, 'work', workId])
    })
  }, [id, workId, root, followsRoot, revision, query, card])

  if (hidesPrivateData(detail.error) || !data || full?.admission === 'host_execution') return null
  const [status, label] =
    'budget' in data
      ? workState(t, data)
      : data.delegation_state
        ? delegationState(t, { state: data.delegation_state })
        : ([states[data.state]![0], stateLabel(t, data.state)] as const)
  const act = async (apply: (work: Work) => void) => {
    const current = card ? await detail.refetch({ cancelRefetch: false }) : detail
    if (current.error || !current.data || current.data.revision !== data.revision) {
      open(workId)
      return
    }
    apply(current.data)
  }
  return (
    <>
      <WorkCard
        title={data.goal}
        status={status}
        statusLabel={label}
        detail={data.wait ? waitText(t, data.wait, zone, locale) : undefined}
        question={'budget' in data ? data.waiting_question?.text : (data.question ?? undefined)}
        onOpen={() => open(data.work_id)}
        onReply={() => void act(reply)}
        onCancel={!terminal(data) ? () => void act(setCancel) : undefined}
      />
      <CancelWorkSheet id={id} work={cancel} close={() => setCancel(null)} />
    </>
  )
})
export function CancelWorkSheet({
  id,
  work,
  close,
}: {
  id: string
  work: Work | null
  close(): void
}) {
  const { t } = useTranslation(['works', 'common'])
  const query = useQueryClient(),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState('')
  useEffect(() => {
    if (work) setProblem('')
  }, [work])
  const observing = !!work && observes(work)
  const submit = async () => {
    if (!work) return
    setBusy(true)
    try {
      const result = unwrap(
        await window.yuki.client.workCommand(id, {
          kind: 'cancel',
          workId: work.work_id,
          expectedRevision: work.revision,
        }),
      )
      setProblem(
        result.problem === 'version_conflict'
          ? t('works:cancelConflict')
          : result.problem
            ? problemText(result.problem)
            : result.state !== 'result'
              ? t('works:cancelUnconfirmed')
              : '',
      )
      close()
      void query.invalidateQueries({ queryKey: [id, 'work', work.work_id] })
      void query.invalidateQueries({ queryKey: [id, 'works'] })
      refreshDelegations(query, id)
      void query.invalidateQueries({ queryKey: [id, 'home'] })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : t('works:cancelFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {problem && <Banner status="failed">{problem}</Banner>}
      <Sheet
        title={t(
          observing
            ? 'works:delegation.stopTitle'
            : work?.delegation
              ? 'works:delegation.cancelTitle'
              : 'works:cancelTitle',
        )}
        open={!!work}
        onClose={close}
        actions={
          <>
            <Button onClick={close}>
              {t(observing ? 'works:delegation.keepWatching' : 'works:keepRunning')}
            </Button>
            <Button variant="destructive" loading={busy} onClick={() => void submit()}>
              {t(
                observing
                  ? 'works:delegation.stop'
                  : work?.delegation
                    ? 'works:delegation.cancel'
                    : 'works:cancelAnyway',
              )}
            </Button>
          </>
        }
      >
        <p>{work?.goal}</p>
        <p>
          {observing
            ? t('works:delegation.stopNote')
            : work?.delegation
              ? t('works:delegation.cancelNote', { agent: agentName(work.delegation) })
              : t('works:cancelNote')}
        </p>
      </Sheet>
    </>
  )
}
function WorkArtifacts({ work, open }: { work: Work; open(source: ArtifactSource): void }) {
  const items = [
    ...new Map(
      work.results
        .flatMap((result) => result.artifacts)
        .flatMap((item) =>
          typeof item.artifact_id === 'string' && typeof item.version === 'string'
            ? [
                [
                  `${item.artifact_id}/${item.version}`,
                  {
                    artifactId: item.artifact_id,
                    version: item.version,
                    name: typeof item.filename === 'string' ? item.filename : item.artifact_id,
                  },
                ] as const,
              ]
            : [],
        ),
    ).values(),
  ]
  if (!items.length) return null
  return (
    <div className={styles.artifactList}>
      {items.map((item) => (
        <button
          className={styles.artifact}
          key={`${item.artifactId}/${item.version}`}
          title={`${item.name} · ${item.artifactId} · ${item.version}`}
          onClick={() => open(item)}
        >
          <File size={18} />
          <span>
            {middleTruncate(item.name)}
            <small>
              {item.version.slice(0, 4)}…{item.version.slice(-4)}
            </small>
          </span>
        </button>
      ))}
    </div>
  )
}
function unique(works: Work[]) {
  return [...new Map(works.map((work) => [work.work_id, work])).values()]
}
