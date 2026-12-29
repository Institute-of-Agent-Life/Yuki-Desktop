import { useState } from 'react'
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
} from '../components/Controls'
import { answer, attemptKey, Outcome, useAttempts } from './NativeAnswer'
import { unwrap } from '../queries/client'
import { useTranslation } from '../i18n'
import { useDisplayTime } from '../state/time'
import { driverName } from './AgentConnector'
import {
  GrantSheet,
  GrantState,
  LabelRow,
  RevokeSheet,
  useGrantCommands,
  useGrantee,
} from './Grants'
import { NativeRequest } from './NativeRequest'
import styles from './Settings.module.css'
import worksStyles from './Works.module.css'

type Instance = Overview['instances'][number]
type Run = PublishedAgentShare['operations'][number]

/** What a command here changes, and what the server's announcements may. */
const READS = ['agent-shares', 'agent-share-requests'] as const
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
  const attempts = useAttempts(id)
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
  const commands = useGrantCommands<Exclude<AgentShareCommand, { action: 'answer' }>>(
    id,
    READS,
    (command) => window.yuki.client.agentShare(id, command),
    (code, command) =>
      command.action === 'publish' && code === 'not_found'
        ? t('agentShares:publishNotFound')
        : undefined,
  )
  const { busy, feedback, setFeedback, send } = commands
  const [publishing, setPublishing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState<PublishedAgentShare>()
  const [stopToo, setStopToo] = useState(false)
  const [instanceId, setInstanceId] = useState('')
  const [label, setLabel] = useState('')
  const grantee = useGrantee(overview.data?.candidates)

  const data = overview.data
  if (!data || overview.error) return null
  const active = new Set(
    data.published.filter((share) => share.state === 'active').map((share) => share.id),
  )
  const pending = requests.error
    ? []
    : (requests.data ?? []).filter((item) => active.has(item.grant_id))
  const targetOf = (item: AgentShareRequest) => ({
    id,
    grantId: item.grant_id,
    operationId: item.operation_id,
    permission: item.permission_id,
  })
  const keys = new Set(pending.map((item) => attemptKey(targetOf(item))))
  if (!data.published.length && !data.received.length && !data.instances.length) return null
  const chosen = data.instances.find((instance) => instance.instance_id === instanceId)
  const ready = !!chosen && !!grantee.id && !!label.trim()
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
        {Object.entries(attempts)
          .filter(([key, a]) => a.grantId && active.has(a.grantId) && !keys.has(key))
          .map(([key, attempt]) => (
            <Outcome key={key} attempt={attempt} />
          ))}
        {pending.map((item) => {
          const target = targetOf(item),
            key = attemptKey(target),
            attempt = attempts[key]
          return (
            <div key={key} className={worksStyles.request} data-share-request>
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
                    native_method: item.native_method,
                    native_request: item.request,
                  } as never,
                }}
                busy={busy || !!attempt?.sending}
                onRespond={(extra) =>
                  answer(
                    query,
                    target,
                    extra.response
                      ? { response: extra.response }
                      : { optionId: String(extra.option_id) },
                  )
                }
              />
              {attempt && <Outcome attempt={attempt} />}
            </div>
          )
        })}
        <SettingsRow
          label={t('agentShares:publishTitle')}
          description={data.instances.length ? undefined : t('agentShares:noInstances')}
        >
          <Button
            disabled={busy || !data.instances.length}
            onClick={() => {
              setInstanceId('')
              grantee.clear()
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
                <GrantState state={share.state} />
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
              <GrantState state={share.state} />
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
      <GrantSheet
        title={
          confirming && chosen
            ? t('agentShares:confirmTitle', {
                person: grantee.name,
                instance: chosen.label ?? chosen.instance_id,
              })
            : t('agentShares:publishTitle')
        }
        open={publishing}
        onClose={() => setPublishing(false)}
        confirming={confirming}
        onConfirming={setConfirming}
        ready={ready}
        fields={
          <>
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
            {grantee.rows}
            <LabelRow value={label} onChange={setLabel} />
          </>
        }
        onGrant={() =>
          send(
            { action: 'publish', instanceId, granteePersonId: grantee.id, label: label.trim() },
            t('agentShares:published'),
          )
        }
        commands={commands}
      >
        <p>{t('agentShares:confirmLead', { person: grantee.name })}</p>
        <ul>
          {RISKS.map((risk) => (
            <li key={risk}>{t(`agentShares:risk.${risk}`)}</li>
          ))}
        </ul>
        <p className={styles.notice}>{t('agentShares:notProvided')}</p>
        <p className={styles.notice}>{t('agentShares:approvals')}</p>
        <p className={styles.notice}>{t('agentShares:mitigations')}</p>
      </GrantSheet>
      <RevokeSheet
        label={revoking?.label}
        onClose={() => setRevoking(undefined)}
        onRevoke={() =>
          send({ action: 'revoke', grantId: revoking!.id, stop: stopToo }, t('agentShares:revoked'))
        }
        commands={commands}
      >
        <p className={styles.notice}>{t('agentShares:revokeDescription')}</p>
        <Checkbox checked={stopToo} onChange={(event) => setStopToo(event.target.checked)}>
          {t('agentShares:stopToo')}
        </Checkbox>
      </RevokeSheet>
    </>
  )
}
