import { useEffect, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AgentShareCommand,
  AgentShareRequest,
  AgentShares as Overview,
  AgentShareScope,
  Connection,
  PublishedAgentShare,
  ShareGroup,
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
  TextArea,
  TextField,
  Toggle,
  type Status,
} from '../components/Controls'
import { ClientProblem, problemText, unwrap } from '../queries/client'
import { useTranslation } from '../i18n'
import { useDisplayTime } from '../state/time'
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

const stateStatus = (state: PublishedAgentShare['state']): Status =>
  state === 'active' ? 'done' : 'offline'
/** A run the owner can still stop: not detached and not known to have ended. */
const stoppable = (run: PublishedAgentShare['operations'][number]) =>
  !run.detached && run.pending !== false
const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

/**
 * Settings → This Computer: the person's shares of dedicated agent instances (Client API 18).
 * The server decides ownership, isolation and membership; this only shows its facts and sends
 * each command once under one request ID.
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
  const [revoking, setRevoking] = useState<PublishedAgentShare>()
  const [stopToo, setStopToo] = useState(false)
  const publishForm = useId()
  const [instanceId, setInstanceId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [memberId, setMemberId] = useState('')
  const [label, setLabel] = useState('')
  const [writePaths, setWritePaths] = useState('')
  const [network, setNetwork] = useState(false)
  const [commands, setCommands] = useState('')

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
  const shareable = data.instances.filter((instance) => instance.shareable)
  if (!data.published.length && !data.received.length && !data.instances.length) return null
  const groupName = (group: { platform: string | null; external_id: string | null }) =>
    group.platform && group.external_id
      ? t('agentShares:group', { platform: group.platform, id: group.external_id })
      : t('agentShares:unknownGroup')
  const chosenGroup: ShareGroup | undefined = data.groups.find(
    (group) => group.space_binding_id === groupId,
  )
  const members = (chosenGroup?.members ?? []).filter(
    (member) => member.person_id !== connection.personId,
  )
  const scope = (value: AgentShareScope) => (
    <>
      <span>
        {value.write_paths.length
          ? t('agentShares:scopeWrite', { paths: value.write_paths.join(', ') })
          : t('agentShares:scopeWriteNone')}
      </span>
      <span>{value.network ? t('agentShares:networkOn') : t('agentShares:networkOff')}</span>
      <span>
        {value.commands.length
          ? t('agentShares:scopeCommands', { commands: value.commands.join(', ') })
          : t('agentShares:scopeCommandsNone')}
      </span>
    </>
  )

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
        {data.published.map((share) => {
          const running = share.operations.filter(stoppable)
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
                      group: groupName(share.group),
                      state: t(`agentShares:state.${share.state}`),
                    })}
                  </span>
                  {scope(share.scope)}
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
                              { action: 'stop', grantId: share.id, operationId: run.operation_id },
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
        <SettingsRow
          label={t('agentShares:publishTitle')}
          description={shareable.length ? undefined : t('agentShares:noneShareable')}
        >
          <Button
            disabled={busy || !shareable.length}
            onClick={() => {
              setInstanceId('')
              setGroupId('')
              setMemberId('')
              setLabel('')
              setWritePaths('')
              setNetwork(false)
              setCommands('')
              setFeedback(undefined)
              setPublishing(true)
            }}
          >
            {t('agentShares:publish')}
          </Button>
        </SettingsRow>
      </SettingsGroup>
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
                      group: groupName(share.group),
                      state: t(`agentShares:state.${share.state}`),
                    })}
                  </span>
                  {scope(share.scope)}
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
        title={t('agentShares:publishTitle')}
        width={560}
        open={publishing}
        onClose={() => {
          if (!busy) setPublishing(false)
        }}
        actions={
          <>
            <Button disabled={busy} onClick={() => setPublishing(false)}>
              {t('common:action.cancel')}
            </Button>
            <Button
              type="submit"
              form={publishForm}
              variant="primary"
              loading={busy}
              disabled={!instanceId || !groupId || !memberId || !label.trim()}
            >
              {t('agentShares:publishAction')}
            </Button>
          </>
        }
      >
        <form
          id={publishForm}
          onSubmit={(event) => {
            event.preventDefault()
            void send(
              {
                action: 'publish',
                instanceId,
                spaceBindingId: groupId,
                granteePersonId: memberId,
                label: label.trim(),
                scope: { write_paths: lines(writePaths), network, commands: lines(commands) },
              },
              t('agentShares:published'),
            ).then((sent) => {
              if (sent) setPublishing(false)
            })
          }}
        >
          {feedback && feedback.status !== 'done' && (
            <Banner status={feedback.status}>{feedback.text}</Banner>
          )}
          <SettingsGroup data-frost-children>
            <SettingsRow label={t('agentShares:field.instance')}>
              <Select
                aria-label={t('agentShares:field.instance')}
                value={instanceId}
                onChange={(event) => {
                  setInstanceId(event.target.value)
                  const chosen = data.instances.find(
                    (instance) => instance.instance_id === event.target.value,
                  )
                  if (!label.trim() && chosen?.label) setLabel(chosen.label)
                }}
              >
                <option value="">{t('agentShares:choose')}</option>
                {data.instances.map((instance) => (
                  <option
                    key={instance.instance_id}
                    value={instance.instance_id}
                    disabled={!instance.shareable}
                  >
                    {instance.shareable
                      ? `${instance.label ?? instance.instance_id} · ${instance.device.label}`
                      : t('agentShares:notShareable', {
                          name: instance.label ?? instance.instance_id,
                        })}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.group')}>
              <Select
                aria-label={t('agentShares:field.group')}
                value={groupId}
                onChange={(event) => {
                  setGroupId(event.target.value)
                  setMemberId('')
                }}
              >
                <option value="">{t('agentShares:choose')}</option>
                {data.groups.map((group) => (
                  <option key={group.space_binding_id} value={group.space_binding_id}>
                    {groupName(group)}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.member')}>
              <Select
                aria-label={t('agentShares:field.member')}
                value={memberId}
                disabled={!chosenGroup}
                onChange={(event) => setMemberId(event.target.value)}
              >
                <option value="">{t('agentShares:choose')}</option>
                {members.map((member) => (
                  <option key={member.person_id} value={member.person_id}>
                    {member.name ?? member.person_id}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.label')}>
              <TextField
                aria-label={t('agentShares:field.label')}
                value={label}
                maxLength={128}
                onChange={(event) => setLabel(event.target.value)}
              />
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.writePaths')}>
              <TextArea
                aria-label={t('agentShares:field.writePaths')}
                value={writePaths}
                onChange={(event) => setWritePaths(event.target.value)}
              />
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.network')}>
              <Toggle
                label={t('agentShares:field.network')}
                checked={network}
                onChange={setNetwork}
              />
            </SettingsRow>
            <SettingsRow label={t('agentShares:field.commands')}>
              <TextArea
                aria-label={t('agentShares:field.commands')}
                value={commands}
                onChange={(event) => setCommands(event.target.value)}
              />
            </SettingsRow>
          </SettingsGroup>
        </form>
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
