import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  ComputerAccess as Overview,
  ComputerAccessCommand,
  Connection,
  PublishedComputerAccess,
} from '../../shared/api'
import { meetsMinimum } from '../../shared/version'
import { Banner, Button, Select, SettingsGroup, SettingsRow } from '../components/Controls'
import { unwrap } from '../queries/client'
import { useTranslation } from '../i18n'
import {
  GrantSheet,
  GrantState,
  LabelRow,
  RevokeSheet,
  useGrantCommands,
  useGrantee,
} from './Grants'
import styles from './Settings.module.css'

const READS = ['computer-access'] as const
/** The first Connector that also gives files back; 0.10.12 only takes them in. */
const EXCHANGING_CONNECTOR = '0.10.13'
/** What exchanging files with someone means, in the order the confirmation lists it. */
const FACTS = ['folder', 'back', 'keep', 'closed', 'separate', 'fullAccess', 'connector'] as const

/**
 * Settings → This Computer: letting another person use one of my computers, one ability at a time
 * (Client API 20), and the computers others opened to me. The ability there is: putting files into
 * the computer's one folder and taking files back out of it.
 * The server decides whose computer it is and who exists, and keeps these grants apart from those
 * of agents; the computer's own full-access switch comes before any of them.
 */
export function ComputerAccess({ connection }: { connection: Connection }) {
  const id = connection.characterId
  const { t } = useTranslation(['computerAccess', 'agentShares'])
  const overview = useQuery({
    queryKey: [id, 'computer-access'],
    queryFn: () => window.yuki.client.read<Overview>(id, { kind: 'computer-access' }).then(unwrap),
  })
  // The Connector on this computer, as the page's own section above reads and updates it.
  const local = useQuery({
    queryKey: ['desktop', 'agent-connector', id],
    queryFn: () => window.yuki.connector.state(id).then(unwrap),
    retry: false,
  })
  const commands = useGrantCommands<ComputerAccessCommand>(
    id,
    READS,
    (command) => window.yuki.client.computerAccess(id, command),
    (code, command) =>
      command.action === 'publish' && code === 'not_found'
        ? t('computerAccess:publishNotFound')
        : undefined,
  )
  const { busy, feedback, setFeedback, send } = commands
  const [publishing, setPublishing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState<PublishedComputerAccess>()
  const [deviceId, setDeviceId] = useState('')
  const [label, setLabel] = useState('')
  const grantee = useGrantee(overview.data?.candidates)

  const data = overview.data
  if (!data || overview.error) return null
  if (!data.published.length && !data.received.length && !data.computers.length) return null
  const chosen = data.computers.find((computer) => computer.id === deviceId)
  const here = local.data?.available ? local.data : undefined
  const outdated =
    data.computers.some((computer) => computer.id === here?.deviceId) &&
    here?.version &&
    meetsMinimum(here.version, EXCHANGING_CONNECTOR) === false
      ? here.version
      : undefined

  return (
    <>
      <SettingsGroup
        data-frost-children
        heading={t('computerAccess:heading')}
        description={t('computerAccess:description')}
      >
        {feedback && !publishing && !revoking && (
          <Banner status={feedback.status}>{feedback.text}</Banner>
        )}
        <SettingsRow
          label={t('computerAccess:publishTitle')}
          description={
            !data.computers.length
              ? t('computerAccess:noComputers')
              : outdated &&
                t('computerAccess:connectorOutdated', {
                  version: outdated,
                  minimum: EXCHANGING_CONNECTOR,
                })
          }
        >
          <Button
            disabled={busy || !data.computers.length}
            onClick={() => {
              setDeviceId('')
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
        <SettingsGroup data-frost-children heading={t('computerAccess:publishedHeading')}>
          {data.published.map((grant) => (
            <SettingsRow
              key={grant.id}
              data-computer-access={grant.id}
              label={grant.label}
              description={
                <span className={styles.shareFacts}>
                  <span>
                    {t('agentShares:publishedRow', {
                      grantee: grant.grantee.name ?? t('agentShares:unknownPerson'),
                      state: t(`agentShares:state.${grant.state}`),
                    })}
                  </span>
                  <span>{t('computerAccess:computer', { name: grant.device.label })}</span>
                  <span>{t(`computerAccess:access.${grant.access}`)}</span>
                </span>
              }
            >
              <GrantState state={grant.state} />
              {grant.state === 'active' && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setFeedback(undefined)
                    setRevoking(grant)
                  }}
                >
                  {t('agentShares:revoke')}
                </Button>
              )}
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
      {!!data.received.length && (
        <SettingsGroup
          data-frost-children
          heading={t('computerAccess:receivedHeading')}
          description={t('computerAccess:receivedDescription')}
        >
          {data.received.map((grant) => (
            <SettingsRow
              key={grant.id}
              data-received-computer-access={grant.id}
              label={grant.label}
              description={
                <span className={styles.shareFacts}>
                  <span>
                    {t('agentShares:receivedRow', {
                      provider: grant.provider ?? t('agentShares:unknownPerson'),
                      state: t(`agentShares:state.${grant.state}`),
                    })}
                  </span>
                  <span>{t(`computerAccess:access.${grant.access}`)}</span>
                </span>
              }
            >
              <GrantState state={grant.state} />
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
      <GrantSheet
        title={
          confirming && chosen
            ? t('computerAccess:confirmTitle', { person: grantee.name, computer: chosen.label })
            : t('computerAccess:publishTitle')
        }
        open={publishing}
        onClose={() => setPublishing(false)}
        confirming={confirming}
        onConfirming={setConfirming}
        ready={!!chosen && !!grantee.id && !!label.trim()}
        fields={
          <>
            <SettingsRow label={t('computerAccess:field.computer')}>
              <Select
                aria-label={t('computerAccess:field.computer')}
                value={deviceId}
                onChange={(event) => {
                  setDeviceId(event.target.value)
                  const picked = data.computers.find(
                    (computer) => computer.id === event.target.value,
                  )
                  if (!label.trim() && picked) setLabel(picked.label)
                }}
              >
                <option value="">{t('agentShares:choose')}</option>
                {data.computers.map((computer) => (
                  <option key={computer.id} value={computer.id}>
                    {computer.label}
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
            {
              action: 'publish',
              deviceId,
              granteePersonId: grantee.id,
              label: label.trim(),
              access: 'receive_files',
            },
            t('agentShares:published'),
          )
        }
        commands={commands}
      >
        <ul>
          {FACTS.map((fact) => (
            <li key={fact}>
              {t(`computerAccess:fact.${fact}`, { minimum: EXCHANGING_CONNECTOR })}
            </li>
          ))}
        </ul>
      </GrantSheet>
      <RevokeSheet
        label={revoking?.label}
        onClose={() => setRevoking(undefined)}
        onRevoke={() => send({ action: 'revoke', grantId: revoking!.id }, t('agentShares:revoked'))}
        commands={commands}
      >
        <p className={styles.notice}>{t('computerAccess:revokeDescription')}</p>
      </RevokeSheet>
    </>
  )
}
