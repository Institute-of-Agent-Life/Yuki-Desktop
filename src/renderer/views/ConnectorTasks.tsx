import { useEffect, useRef, useState } from 'react'
import { refreshExact } from '../queries/refresh'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import type { Connection, Work } from '../../shared/api'
import type {
  ConnectorOperation,
  ConnectorSession,
  ConnectorState,
  ConnectorTarget,
  ConnectorSubmission,
} from '../../shared/connector'
import {
  Banner,
  Button,
  Disclosure,
  Segmented,
  Select,
  SettingsGroup,
  SettingsRow,
  Sheet,
  TextField,
  useRefreshing,
} from '../components/Controls'
import { hidesPrivateData, unwrap, useApiRevision } from '../queries/client'
import styles from './Settings.module.css'
import { NativeRequest } from './NativeRequest'
import { ConnectorTerminals } from './ConnectorTerminals'
import activityStyles from './LocalComputer.module.css'
import { useTranslation } from '../i18n'
import {
  delegationState,
  delegationStatus,
  observes,
  relationshipLabel,
  useDelegations,
} from './Delegations'
import { CancelWorkSheet } from './Works'

export function ConnectorTasks({
  connection,
  state,
}: {
  connection: Connection
  state: Extract<ConnectorState, { available: true }>
}) {
  const query = useQueryClient()
  const { t } = useTranslation(['connector', 'common'])
  const works = useTranslation(['works', 'common']).t
  const instances = (state.admission?.instances ?? []).filter((item) =>
    state.instances.some((local) => local.id === item.localId),
  )
  const catalogKnown = state.admission?.matched != null && Array.isArray(state.admission.instances)
  const [activity, setActivity] = useState<'native' | 'terminals'>('native')
  const [instance, setInstance] = useState(() => (instances.length === 1 ? instances[0]!.id : ''))
  const currentInstance = useRef(instance)
  currentInstance.current = instances.some((item) => item.id === instance) ? instance : ''
  const [sessions, setSessions] = useState<ConnectorSession[]>([])
  const [cursor, setCursor] = useState<string | null>()
  const [session, setSession] = useState('')
  const [text, setText] = useState('')
  const [cwd, setCwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [receipt, setReceipt] = useState<ConnectorSubmission>()
  const [cancelling, setCancelling] = useState<Work | null>(null)
  // Only a refresh the person asked for shows on its button; hints read in the background.
  const [refreshing, refresh] = useRefreshing()
  const [rereading, reread] = useRefreshing()
  // This device's delegations and observations, cancelled as the Works they are.
  const delegations = useDelegations(connection.characterId)
  const here = (delegations.data ?? []).filter(
    (work) => work.delegation.executor.device_id === state.deviceId,
  )
  const submittedPayload = useRef('')
  const submittedText = useRef('')
  const operations = useInfiniteQuery({
    queryKey: ['connector-operations', connection.characterId, state.deviceId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      window.yuki.connector
        .operations(connection.characterId, undefined, pageParam, state.deviceId)
        .then(unwrap),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
  })
  const detail = useInfiniteQuery({
    queryKey: ['connector-operation', connection.characterId, selectedId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      window.yuki.connector.operation(connection.characterId, selectedId!, pageParam).then(unwrap),
    getNextPageParam: (page, _pages, cursor) =>
      page.next_cursor !== cursor ? page.next_cursor : undefined,
    enabled: !!selectedId,
    retry: false,
  })
  const pages = hidesPrivateData(detail.error) ? undefined : detail.data?.pages
  const latest = pages?.at(-1)
  const selected = latest
    ? { ...latest, events: pages!.flatMap((page) => page.events ?? []) }
    : undefined
  // Client API 14 makes a watched session observe-only: no input, native control or answer
  // goes to it. Older servers never did, so their watch keeps its previous controls; while
  // the revision is unread the stricter reading applies.
  const revision = useApiRevision(connection.characterId)
  const current = revision === undefined || revision >= 14
  const watching = current && selected?.action === 'watch'
  useEffect(() => {
    if (catalogKnown && instance && !instances.some((item) => item.id === instance)) {
      setInstance('')
      setSession('')
      setSessions([])
      setCursor(undefined)
    }
  }, [catalogKnown, instance, instances])
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind) => {
        if (character !== connection.characterId) return
        if (kind === 'agent-progress') {
          refreshExact(
            query,
            ['connector-operations', character, state.deviceId],
            ['connector-operation', character, selectedId],
            [character, 'delegations', 'active'],
          )
        } else if (['sync', 'refresh', 'connector', 'work', 'conversation'].includes(kind)) {
          for (const filter of [
            { queryKey: ['connector-operations', character] },
            { queryKey: ['connector-operation', character] },
            // This device's delegations (useDelegations), so a cancel carries the current revision.
            { queryKey: [character, 'delegations'] },
          ]) {
            const refresh = () => query.invalidateQueries(filter, { cancelRefetch: false })
            const pending = query.getQueryCache().find({ ...filter, type: 'active' })?.promise
            if (pending) void pending.then(refresh, () => {})
            else void refresh()
          }
        }
      }),
    [connection.characterId, query, state.deviceId, selectedId],
  )
  const perform = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('connector:tasks.unconfirmed'))
    } finally {
      setBusy(false)
    }
  }
  const showReceipt = (result: ConnectorSubmission) => {
    setReceipt(result)
    if (
      (result.state === 'accepted' || result.state === 'result') &&
      !result.problem &&
      text === submittedText.current
    )
      setText('')
    setMessage(
      result.state === 'draft'
        ? t('connector:tasks.draft', { id: result.requestId })
        : result.state === 'submitted'
          ? t('connector:tasks.submitted', { id: result.requestId })
          : result.problem
            ? t('connector:tasks.ended', { id: result.requestId, problem: result.problem })
            : t('connector:tasks.accepted', { id: result.requestId, name: connection.name }),
    )
  }
  const verify = () =>
    perform(async () => {
      if (receipt)
        showReceipt(
          unwrap(await window.yuki.client.verify(connection.characterId, receipt.requestId)),
        )
    })
  const submit = async (
    intent: ConnectorTarget['intent'],
    operation?: ConnectorOperation,
    extra: Partial<ConnectorTarget> = {},
  ) => {
    const target: ConnectorTarget = {
      device_id: state.deviceId!,
      instance_id: operation?.instance_id ?? instance,
      intent,
      ...(operation?.session_id
        ? { session_id: operation.session_id }
        : session
          ? { session_id: session }
          : {}),
      ...(operation?.execution_id ? { execution_id: operation.execution_id } : {}),
      ...(operation ? { operation_id: operation.id } : {}),
      ...(!operation && !session && cwd ? { cwd } : {}),
      ...extra,
    }
    const input = {
      text:
        text.trim() ||
        (intent === 'detach'
          ? operation?.action === 'watch'
            ? '請停止觀察這個會話'
            : '請結束這項委派，保留原生任務'
          : intent === 'cancel'
            ? '請取消這項委派'
            : '請繼續處理原生任務'),
      agentTarget: target,
    }
    const payload = JSON.stringify(input)
    if (
      receipt &&
      (receipt.state === 'draft' || receipt.state === 'submitted') &&
      submittedPayload.current === payload
    ) {
      showReceipt(
        unwrap(await window.yuki.client.verify(connection.characterId, receipt.requestId)),
      )
      return
    }
    const result = unwrap(await window.yuki.connector.submit(connection.characterId, input))
    submittedPayload.current = payload
    submittedText.current = text
    showReceipt(result)
    if (
      (result.state === 'accepted' || result.state === 'result') &&
      !result.problem &&
      (intent === 'prompt' || intent === 'queue' || intent === 'steer')
    )
      setText('')
    await operations.refetch()
  }
  const loadSessions = (next = false) =>
    perform(async () => {
      const target = instance
      const result = unwrap(
        await window.yuki.connector.sessions(
          connection.characterId,
          target,
          next ? (cursor ?? undefined) : undefined,
        ),
      )
      if (currentInstance.current !== target) return
      setSessions(next ? [...sessions, ...result.sessions] : result.sessions)
      setCursor(result.next_cursor)
    })
  // What a request just made answered: shown where it was made, over the receipt or on the page.
  const outcome = (
    <>
      {error && <Banner status="failed">{error}</Banner>}
      {message && (
        <Banner
          status={
            receipt?.state === 'draft' || receipt?.state === 'submitted'
              ? 'unknown'
              : receipt?.problem
                ? 'failed'
                : 'done'
          }
        >
          {message}
        </Banner>
      )}
      {receipt && (receipt.state === 'draft' || receipt.state === 'submitted') && (
        <Button disabled={busy} onClick={() => void verify()}>
          {t('connector:tasks.verify')}
        </Button>
      )}
    </>
  )
  return (
    <>
      <Segmented
        label={t('connector:tasks.activity')}
        items={[
          { value: 'native', label: t('connector:tasks.native') },
          { value: 'terminals', label: t('connector:tasks.terminals') },
        ]}
        value={activity}
        onChange={setActivity}
      />
      <section
        role="tabpanel"
        hidden={activity !== 'native'}
        aria-label={t('connector:tasks.native')}
        data-frost-children
      >
        <div className={activityStyles.toolbar}>
          <h3>{t('connector:tasks.heading')}</h3>
          <Button
            disabled={busy}
            loading={refreshing}
            onClick={() => refresh(operations.refetch(), ...(selectedId ? [detail.refetch()] : []))}
          >
            {t('connector:refresh')}
          </Button>
        </div>
        <p className={styles.notice}>
          {instances.length
            ? t(current ? 'connector:tasks.intro' : 'connector:tasks.introLegacy')
            : catalogKnown
              ? t('connector:tasks.noAgents')
              : t('connector:tasks.catalogUnknown')}
        </p>
        {!selectedId && outcome}
        {!!here.length && (
          <section aria-label={t('connector:tasks.here')} className={activityStyles.delegations}>
            <h3>{t('connector:tasks.here')}</h3>
            <SettingsGroup>
              {here.map((work) => (
                <SettingsRow
                  key={work.work_id}
                  label={work.goal}
                  description={[
                    delegationState(works, work.delegation)[1],
                    relationshipLabel(works, work.delegation),
                    delegationStatus(works, work),
                  ].join(' · ')}
                >
                  <Button variant="destructive" onClick={() => setCancelling(work)}>
                    {works(observes(work) ? 'works:delegation.stop' : 'works:delegation.cancel')}
                  </Button>
                </SettingsRow>
              ))}
            </SettingsGroup>
          </section>
        )}
        <CancelWorkSheet
          id={connection.characterId}
          work={cancelling}
          close={() => setCancelling(null)}
        />
        {instances.length > 0 && (
          <>
            <SettingsRow label={t('connector:tasks.admittedAgents')}>
              <Select
                aria-label={t('connector:tasks.agent')}
                value={instance}
                onChange={(event) => {
                  currentInstance.current = event.target.value
                  setInstance(event.target.value)
                  setSessions([])
                  setSession('')
                  setCursor(undefined)
                  setSelectedId(undefined)
                  setCwd('')
                }}
              >
                <option value="">{t('connector:tasks.chooseAgent')}</option>
                {instances.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label} · {item.driver}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            <div className={styles.actions}>
              <Button disabled={busy || !instance} onClick={() => void loadSessions()}>
                {t('connector:tasks.loadSessions')}
              </Button>
              {cursor && (
                <Button disabled={busy} onClick={() => void loadSessions(true)}>
                  {t('connector:tasks.moreSessions')}
                </Button>
              )}
            </div>
            <SettingsRow label={t('connector:tasks.session')}>
              <Select
                aria-label={t('connector:tasks.sessionLabel')}
                value={session}
                onChange={(event) => setSession(event.target.value)}
              >
                <option value="">{t('connector:tasks.newSession')}</option>
                {sessions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label ?? item.id}
                    {item.status ? ` · ${item.status}` : ''}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            {!session && (
              <Disclosure summary={t('connector:tasks.cwdSummary')}>
                <p className={styles.notice}>{t('connector:tasks.cwdHint')}</p>
                <SettingsRow label={t('connector:tasks.cwd')}>
                  <TextField
                    aria-label={t('connector:tasks.cwd')}
                    value={cwd}
                    onChange={(event) => setCwd(event.target.value)}
                    placeholder={t('connector:tasks.cwdPlaceholder')}
                  />
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        const selected = unwrap(await window.yuki.connector.chooseProject())
                        if (selected) setCwd(selected)
                      })
                    }
                  >
                    {t('connector:tasks.chooseFolder')}
                  </Button>
                </SettingsRow>
              </Disclosure>
            )}
            <SettingsRow label={t('connector:tasks.request')}>
              <TextField
                aria-label={t('connector:tasks.requestLabel')}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </SettingsRow>
            <div className={styles.actions}>
              <Button
                disabled={busy || !instance || !text.trim()}
                onClick={() => void perform(() => submit('prompt'))}
              >
                {t('connector:tasks.run')}
              </Button>
              <Button
                disabled={busy || !instance || !session}
                onClick={() => void perform(() => submit('watch'))}
              >
                {t('connector:tasks.watch')}
              </Button>
            </div>
          </>
        )}
        {operations.isError && (
          <Banner status="unknown">{t('connector:tasks.operationsUnavailable')}</Banner>
        )}
        <SettingsGroup>
          {!hidesPrivateData(operations.error) &&
            operations.data?.pages
              .flatMap((page) => page.operations)
              .map((operation) => (
                <SettingsRow
                  key={operation.id}
                  label={operation.action ?? operation.id}
                  description={t('connector:tasks.operationDescription', {
                    work: operation.work_id ?? '—',
                    status: operation.status,
                  })}
                >
                  <Button disabled={busy} onClick={() => setSelectedId(operation.id)}>
                    {t('connector:tasks.viewReceipt')}
                  </Button>
                </SettingsRow>
              ))}
        </SettingsGroup>
        {!hidesPrivateData(operations.error) && operations.hasNextPage && (
          <Button
            disabled={busy}
            loading={operations.isFetchingNextPage}
            onClick={() => void operations.fetchNextPage()}
          >
            {t('connector:tasks.moreOperations')}
          </Button>
        )}
        {/* The original receipt opens over the list, where it was asked for. */}
        <Sheet
          title={t('connector:tasks.operation', { id: selectedId ?? '' })}
          open={!!selectedId}
          width={640}
          onClose={() => setSelectedId(undefined)}
          actions={
            <>
              {selected && !watching && (
                <>
                  <Button
                    disabled={busy || !text.trim()}
                    onClick={() => void perform(() => submit('queue', selected))}
                  >
                    {t('connector:tasks.queue')}
                  </Button>
                  <Button
                    disabled={busy || !text.trim()}
                    onClick={() => void perform(() => submit('steer', selected))}
                  >
                    {t('connector:tasks.steer')}
                  </Button>
                </>
              )}
              {selected && (
                <Button
                  disabled={busy}
                  onClick={() => void perform(() => submit('detach', selected))}
                >
                  {t(
                    watching
                      ? 'connector:tasks.stopObserving'
                      : current
                        ? 'connector:tasks.detach'
                        : 'connector:tasks.detachLegacy',
                  )}
                </Button>
              )}
              {selected && !watching && (
                <Button
                  disabled={busy}
                  variant="destructive"
                  onClick={() => void perform(() => submit('cancel', selected))}
                >
                  {t(current ? 'connector:tasks.cancel' : 'connector:tasks.cancelLegacy')}
                </Button>
              )}
              <Button loading={rereading} onClick={() => reread(detail.refetch())}>
                {t('connector:tasks.refreshReceipt')}
              </Button>
              <Button variant="primary" onClick={() => setSelectedId(undefined)}>
                {t('common:action.close')}
              </Button>
            </>
          }
        >
          {detail.isPending && <p role="status">{t('connector:tasks.readingReceipt')}</p>}
          {detail.isError && (
            <Banner status="unknown">{t('connector:tasks.receiptUnavailable')}</Banner>
          )}
          {outcome}
          {selected && (
            <>
              <p className={styles.notice}>
                {t('connector:statusLine', { status: selected.status })}
                {selected.uncertain && t('connector:tasks.resultUnconfirmed')}
                {selected.pending && t('connector:pendingFlag')}
                {' · '}
                {t('connector:tasks.sessionOf', {
                  id: selected.session_id ?? t('connector:tasks.unknownId'),
                })}
                {' · '}
                {t('connector:tasks.executionOf', {
                  id: selected.execution_id ?? t('connector:tasks.unknownId'),
                })}
              </p>
              <p className={styles.notice}>
                {typeof selected.result?.text === 'string' ? selected.result.text : ''}
              </p>
              {selected.result && (
                <Disclosure summary={t('connector:tasks.structuredReceipt')}>
                  <pre className={styles.terminalOutput}>
                    {JSON.stringify(selected.result, null, 2)}
                  </pre>
                </Disclosure>
              )}
              {!watching && (
                <SettingsRow label={t('connector:tasks.followUp')}>
                  <TextField
                    aria-label={t('connector:tasks.followUp')}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                </SettingsRow>
              )}
              {selected.events?.map((event) => (
                <NativeRequest
                  key={event.cursor}
                  event={event}
                  busy={busy}
                  observed={watching}
                  onRespond={(extra) => perform(() => submit('respond', selected, extra))}
                />
              ))}
              {detail.hasNextPage && (
                <Button
                  disabled={busy}
                  loading={detail.isFetchingNextPage}
                  onClick={() => void detail.fetchNextPage()}
                >
                  {t('connector:tasks.moreProgress')}
                </Button>
              )}
            </>
          )}
        </Sheet>
      </section>
      <section
        role="tabpanel"
        hidden={activity !== 'terminals'}
        aria-label={t('connector:tasks.terminals')}
        data-frost-children
      >
        {state.deviceId && <ConnectorTerminals connection={connection} deviceId={state.deviceId} />}
      </section>
    </>
  )
}
