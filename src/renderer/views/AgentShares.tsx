import { useEffect, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AgentShareCommand,
  AgentShareRequest,
  AgentShares as Overview,
  Connection,
  PublishedAgentShare,
} from '../../shared/api'
import {
  Banner,
  Button,
  Checkbox,
  Select,
  SettingsGroup,
  SettingsRow,
  Sheet,
  StatusPill,
  TextField,
  type Status,
} from '../components/Controls'
import { ClientProblem, problemText, unwrap } from '../queries/client'
import { useTranslation } from '../i18n'
import { useDisplayTime } from '../state/time'
import { driverName } from './AgentConnector'
import { NativeRequest } from './NativeRequest'
import styles from './Settings.module.css'
import worksStyles from './Works.module.css'

/** A command before it has its request ID. */
type Unsent = AgentShareCommand extends infer C
  ? C extends unknown
    ? Omit<C, 'requestId'>
    : never
  : never
type Feedback = { status: Status; text: string }
type Instance = Overview['instances'][number]
type Run = PublishedAgentShare['operations'][number]

/** The picker's choice of someone outside the server's candidates, named by Person ID. */
const OTHER = 'other'
/** What a grantee can do with the owner's agent, in the order the confirmation lists it. */
const RISKS = [
  'account',
  'files',
  'accounts',
  'usage',
  'workingDirectory',
  'revoke',
  'injection',
] as const

const stateStatus = (state: PublishedAgentShare['state']): Status =>
  state === 'active' ? 'done' : 'offline'
/** A run the owner can still stop: not detached and not known to have ended. */
const stoppable = (run: Run) => !run.detached && run.pending !== false
const latest = (runs: Run[]) =>
  runs.reduce<Run | undefined>(
    (last, run) => (!last || run.created_at > last.created_at ? run : last),
    undefined,
  )
const instanceName = (instance: Instance) =>
  `${instance.label ?? instance.instance_id} · ${instance.device.label}`

/**
 * Settings → This Computer: letting another person use one of my agent instances, and those
 * others let me use (Client API 19). Any configured instance can be granted to any person; the
 * server decides ownership and who exists. This only shows its facts, confirms the risks before
 * a grant and sends each command once under one request ID.
 */
export function AgentShares({ connection }: { connection: Connection }) {
  const id = connection.characterId
  const query = useQueryClient()
  const { t } = useTranslation(['agentShares', 'common'])
  const { date } = useDisplayTime()
  const overview = useQuery({
    queryKey: [id, 'agent-shares'],
    queryFn: () => window.yuki.client.read<Overview>(id, { kind: 'agent-shares' }).then(unwrap),
  })
  const requests = useQuery({
    queryKey: [id, 'agent-share-requests'],
    queryFn: () =>
      window.yuki.client
        .read<{ requests: AgentShareRequest[] }>(id, { kind: 'agent-share-requests' })
        .then(unwrap)
        .then((page) => page.requests),
  })
  // While this page is open, each commit the server announces may be a new approval;
  // nothing is pushed while it is closed (the page says so).
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind) => {
        if (character !== id || kind !== 'refresh') return
        for (const key of ['agent-shares', 'agent-share-requests'])
          void query.invalidateQueries({ queryKey: [id, key] })
      }),
    [id, query],
  )
  // A command whose reply never came keeps its request ID: sending the same command again
  // reads the server's receipt of the first instead of making a second.
  const requestIds = useRef(new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const [publishing, setPublishing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState<PublishedAgentShare>()
  const [stopToo, setStopToo] = useState(false)
  const publishForm = useId()
  const [instanceId, setInstanceId] = useState('')
  const [person, setPerson] = useState('')
  const [typedPerson, setTypedPerson] = useState('')
  const [label, setLabel] = useState('')

  async function send(command: Unsent, done: string) {
    const key = JSON.stringify(command)
    const requestId = requestIds.current.get(key) ?? crypto.randomUUID()
    requestIds.current.set(key, requestId)
    setBusy(true)
    setFeedback(undefined)
    try {
      unwrap(
        await window.yuki.client.agentShare(id, { ...command, requestId } as AgentShareCommand),
      )
      requestIds.current.delete(key)
      setFeedback({ status: 'done', text: done })
      return true
    } catch (error) {
      const code = error instanceof ClientProblem ? error.code : 'unknown'
      const unconfirmed = code === 'transport_unknown' || code === 'unknown'
      if (!unconfirmed) requestIds.current.delete(key)
      setFeedback({
        status: unconfirmed ? 'unknown' : 'failed',
        text: unconfirmed
          ? t('agentShares:unconfirmed')
          : code === 'request_already_answered'
            ? t('agentShares:answeredElsewhere')
            : command.action === 'publish' && code === 'not_found'
              ? t('agentShares:publishNotFound')
              : problemText(code),
      })
      return false
    } finally {
      setBusy(false)
      for (const kind of ['agent-shares', 'agent-share-requests'])
        void query.invalidateQueries({ queryKey: [id, kind] })
    }
  }

  const data = overview.data
  if (!data) return null
  const pending = requests.data ?? []
  if (!data.published.length && !data.received.length && !data.instances.length) return null
  const chosen = data.instances.find((instance) => instance.instance_id === instanceId)
  const grantee = person === OTHER ? typedPerson.trim() : person
  const granteeName =
    person === OTHER
      ? grantee
      : (data.candidates.find((candidate) => candidate.person_id === grantee)?.name ?? grantee)
  const ready = !!chosen && !!grantee && !!label.trim()
  const grantedInstance = (share: PublishedAgentShare) => {
    const instance = data.instances.find((item) => item.instance_id === share.instance_id)
    return instance
      ? instanceName(instance)
      : share.driver
        ? driverName(share.driver)
        : share.instance_id
  }

  return (
    <>
      <SettingsGroup
        data-frost-children
        heading={t('agentShares:heading')}
        description={t('agentShares:description')}
      >
        {feedback && !publishing && !revoking && (
          <Banner status={feedback.status}>{feedback.text}</Banner>
        )}
        {pending.map((item) => (
          <div key={item.permission_id} className={worksStyles.request} data-share-request>
            <p>
              {item.tool
                ? t('agentShares:requestTool', {
                    grantee: item.grantee ?? t('agentShares:unknownPerson'),
                    name: item.grant_label,
                    tool: item.tool,
                  })
                : t('agentShares:request', {
                    grantee: item.grantee ?? t('agentShares:unknownPerson'),
                    name: item.grant_label,
                  })}
            </p>
            <NativeRequest
              event={{
                cursor: Number(item.permission_id),
                kind: 'permission',
                permission_id: item.permission_id,
                payload: {
                  tool: item.tool,
                  options: item.options,
                  native_request: item.request,
                } as never,
              }}
              busy={busy}
              onRespond={async (extra) => {
                await send(
                  extra.response
                    ? {
                        action: 'answer',
                        permissionId: item.permission_id,
                        response: extra.response,
                      }
                    : {
                        action: 'answer',
                        permissionId: item.permission_id,
                        optionId: String(extra.option_id),
                      },
                  t('agentShares:answered'),
                )
              }}
            />
          </div>
        ))}
        <SettingsRow
          label={t('agentShares:publishTitle')}
          description={data.instances.length ? undefined : t('agentShares:noInstances')}
        >
          <Button
            disabled={busy || !data.instances.length}
            onClick={() => {
              setInstanceId('')
              setPerson('')
              setTypedPerson('')
              setLabel('')
              setConfirming(false)
              setFeedback(undefined)
              setPublishing(true)
            }}
          >
            {t('agentShares:publish')}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      {!!data.published.length && (
        <SettingsGroup data-frost-children heading={t('agentShares:publishedHeading')}>
          {data.published.map((share) => {
            const running = share.operations.filter(stoppable)
            const last = latest(share.operations)
            return (
              <SettingsRow
                key={share.id}
                data-share={share.id}
                label={share.label}
                description={
                  <span className={styles.shareFacts}>
                    <span>
                      {t('agentShares:publishedRow', {
                        grantee: share.grantee.name ?? t('agentShares:unknownPerson'),
                        state: t(`agentShares:state.${share.state}`),
                      })}
                    </span>
                    <span>{t('agentShares:instance', { name: grantedInstance(share) })}</span>
                    <span>
                      {last
                        ? t('agentShares:lastRun', { time: date(last.created_at) })
                        : t('agentShares:noRuns')}
                    </span>
                    {!!share.operations.length && (
                      <span>{t('agentShares:runs', { count: share.operations.length })}</span>
                    )}
                    {share.operations.map((run) =>
                      stoppable(run) ? (
                        <span key={run.operation_id} className={styles.shareRun}>
                          {t('agentShares:runAt', { time: date(run.created_at) })}{' '}
                          <Button
                            disabled={busy}
                            aria-label={t('agentShares:stopName', { time: date(run.created_at) })}
                            onClick={() =>
                              void send(
                                {
                                  action: 'stop',
                                  grantId: share.id,
                                  operationId: run.operation_id,
                                },
                                t('agentShares:stopped'),
                              )
                            }
                          >
                            {t('agentShares:stop')}
                          </Button>
                        </span>
                      ) : null,
                    )}
                  </span>
                }
              >
                <StatusPill status={stateStatus(share.state)}>
                  {t(`agentShares:state.${share.state}`)}
                </StatusPill>
                {running.length > 1 && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void send({ action: 'stop', grantId: share.id }, t('agentShares:stopped'))
                    }
                  >
                    {t('agentShares:stopAll')}
                  </Button>
                )}
                {share.state === 'active' && (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setStopToo(false)
                      setRevoking(share)
                    }}
                  >
                    {t('agentShares:revoke')}
                  </Button>
                )}
              </SettingsRow>
            )
          })}
        </SettingsGroup>
      )}
      {!!data.received.length && (
        <SettingsGroup data-frost-children heading={t('agentShares:receivedHeading')}>
          {data.received.map((share) => (
            <SettingsRow
              key={share.id}
              data-received-share={share.id}
              label={share.label}
              description={
                <span className={styles.shareFacts}>
                  <span>
                    {t('agentShares:receivedRow', {
                      provider: share.provider ?? t('agentShares:unknownPerson'),
                      state: t(`agentShares:state.${share.state}`),
                    })}
                  </span>
                  {share.driver && <span>{driverName(share.driver)}</span>}
                </span>
              }
            >
              <StatusPill status={stateStatus(share.state)}>
                {t(`agentShares:state.${share.state}`)}
              </StatusPill>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
      <Sheet
        title={
          confirming && chosen
            ? t('agentShares:confirmTitle', {
                person: granteeName,
                instance: chosen.label ?? chosen.instance_id,
              })
            : t('agentShares:publishTitle')
        }
        width={560}
        open={publishing}
        onClose={() => {
          if (!busy) setPublishing(false)
        }}
        actions={
          confirming ? (
            <>
              <Button
                disabled={busy}
                onClick={() => {
                  setFeedback(undefined)
                  setConfirming(false)
                }}
              >
                {t('agentShares:back')}
              </Button>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void send(
                    {
                      action: 'publish',
                      instanceId,
                      granteePersonId: grantee,
                      label: label.trim(),
                    },
                    t('agentShares:published'),
                  ).then((sent) => {
                    if (sent) setPublishing(false)
                  })
                }
              >
                {t('agentShares:publishAction')}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setPublishing(false)}>{t('common:action.cancel')}</Button>
              <Button type="submit" form={publishForm} variant="primary" disabled={!ready}>
                {t('agentShares:continue')}
              </Button>
            </>
          )
        }
      >
        {feedback && feedback.status !== 'done' && (
          <Banner status={feedback.status}>{feedback.text}</Banner>
        )}
        {confirming ? (
          <div className={styles.grantRisks}>
            <p>{t('agentShares:confirmLead', { person: granteeName })}</p>
            <ul>
              {RISKS.map((risk) => (
                <li key={risk}>{t(`agentShares:risk.${risk}`)}</li>
              ))}
            </ul>
            <p className={styles.notice}>{t('agentShares:notProvided')}</p>
            <p className={styles.notice}>{t('agentShares:approvals')}</p>
            <p className={styles.notice}>{t('agentShares:mitigations')}</p>
          </div>
        ) : (
          <form
            id={publishForm}
            onSubmit={(event) => {
              event.preventDefault()
              setFeedback(undefined)
              setConfirming(true)
            }}
          >
            <SettingsGroup data-frost-children>
              <SettingsRow label={t('agentShares:field.instance')}>
                <Select
                  aria-label={t('agentShares:field.instance')}
                  value={instanceId}
                  onChange={(event) => {
                    setInstanceId(event.target.value)
                    const picked = data.instances.find(
                      (instance) => instance.instance_id === event.target.value,
                    )
                    if (!label.trim() && picked?.label) setLabel(picked.label)
                  }}
                >
                  <option value="">{t('agentShares:choose')}</option>
                  {data.instances.map((instance) => (
                    <option key={instance.instance_id} value={instance.instance_id}>
                      {instanceName(instance)}
                    </option>
                  ))}
                </Select>
              </SettingsRow>
              <SettingsRow label={t('agentShares:field.person')}>
                <Select
                  aria-label={t('agentShares:field.person')}
                  value={person}
                  onChange={(event) => setPerson(event.target.value)}
                >
                  <option value="">{t('agentShares:choose')}</option>
                  {data.candidates.map((candidate) => (
                    <option key={candidate.person_id} value={candidate.person_id}>
                      {candidate.name ?? candidate.person_id}
                    </option>
                  ))}
                  <option value={OTHER}>{t('agentShares:otherPerson')}</option>
                </Select>
              </SettingsRow>
              {person === OTHER && (
                <SettingsRow label={t('agentShares:field.personId')}>
                  <TextField
                    aria-label={t('agentShares:field.personId')}
                    value={typedPerson}
                    spellCheck={false}
                    onChange={(event) => setTypedPerson(event.target.value)}
                  />
                </SettingsRow>
              )}
              <SettingsRow label={t('agentShares:field.label')}>
                <TextField
                  aria-label={t('agentShares:field.label')}
                  value={label}
                  maxLength={128}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </SettingsRow>
            </SettingsGroup>
          </form>
        )}
      </Sheet>
      <Sheet
        title={t('agentShares:revokeTitle', { name: revoking?.label ?? '' })}
        open={!!revoking}
        onClose={() => {
          if (!busy) setRevoking(undefined)
        }}
        actions={
          <>
            <Button disabled={busy} onClick={() => setRevoking(undefined)}>
              {t('common:action.cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={busy}
              onClick={() =>
                void send(
                  { action: 'revoke', grantId: revoking!.id, stop: stopToo },
                  t('agentShares:revoked'),
                ).then((sent) => {
                  if (sent) setRevoking(undefined)
                })
              }
            >
              {t('agentShares:confirmRevoke')}
            </Button>
          </>
        }
      >
        {feedback && feedback.status !== 'done' && (
          <Banner status={feedback.status}>{feedback.text}</Banner>
        )}
        <p className={styles.notice}>{t('agentShares:revokeDescription')}</p>
        <Checkbox checked={stopToo} onChange={(event) => setStopToo(event.target.checked)}>
          {t('agentShares:stopToo')}
        </Checkbox>
      </Sheet>
    </>
  )
}
