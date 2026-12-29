import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { refreshExact } from '../queries/refresh'
import { receiptChanged } from '../../shared/sync'
import type { ApiReply, AgentShares } from '../../shared/api'
import {
  Banner,
  Button,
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
import styles from './Settings.module.css'

// What the two grants to another person share on the page: one of my agents (AgentShares) and
// one of my computers (ComputerAccess). Only the form is shared; neither grant follows from the
// other.

/** A command before it has its request ID. */
type Unsent<C> = C extends unknown ? Omit<C, 'requestId'> : never
type Feedback = { status: Status; text: string }

/**
 * Sends grant commands one at a time and says what came of each, then reads `kinds` (one list,
 * kept by the caller) again; they are also read again whenever the server announces a commit
 * while the page is open. `problem` words the refusals that mean something of their own here.
 */
export function useGrantCommands<C extends { requestId: string }>(
  id: string,
  kinds: readonly ['agent-shares' | 'computer-access', ...string[]],
  post: (command: C) => Promise<ApiReply<unknown>>,
  problem: (code: string, command: Unsent<C>) => string | undefined,
) {
  const query = useQueryClient()
  const { t } = useTranslation(['agentShares'])
  // A command whose reply never came keeps its request ID: sending the same command again
  // reads the server's receipt of the first instead of making a second.
  const requestIds = useRef(new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind, data) => {
        if (character !== id || (kind !== 'sync' && !receiptChanged(kind, data, kinds[0]))) return
        for (const key of kinds) refreshExact(query, [id, key])
      }),
    [id, query, kinds],
  )
  async function send(command: Unsent<C>, done: string) {
    const key = JSON.stringify(command)
    const requestId = requestIds.current.get(key) ?? crypto.randomUUID()
    requestIds.current.set(key, requestId)
    setBusy(true)
    setFeedback(undefined)
    try {
      unwrap(await post({ ...command, requestId } as unknown as C))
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
          : (problem(code, command) ?? problemText(code)),
      })
      return false
    } finally {
      setBusy(false)
      for (const kind of kinds) refreshExact(query, [id, kind])
    }
  }
  return { busy, feedback, setFeedback, send }
}
type Commands = Pick<
  ReturnType<typeof useGrantCommands<{ requestId: string }>>,
  'busy' | 'feedback' | 'setFeedback'
>

/** The picker's choice of someone outside the server's candidates, named by Person ID. */
const OTHER = 'other'
/** Whom a grant is for: one of the server's candidates, or a Person ID typed by hand. */
export function useGrantee(candidates: AgentShares['candidates'] = []) {
  const { t } = useTranslation(['agentShares'])
  const [person, setPerson] = useState('')
  const [typed, setTyped] = useState('')
  const grantee = person === OTHER ? typed.trim() : person
  return {
    id: grantee,
    name:
      person === OTHER
        ? grantee
        : (candidates.find((candidate) => candidate.person_id === grantee)?.name ?? grantee),
    clear() {
      setPerson('')
      setTyped('')
    },
    rows: (
      <>
        <SettingsRow label={t('agentShares:field.person')}>
          <Select
            aria-label={t('agentShares:field.person')}
            value={person}
            onChange={(event) => setPerson(event.target.value)}
          >
            <option value="">{t('agentShares:choose')}</option>
            {candidates.map((candidate) => (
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
              value={typed}
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
            />
          </SettingsRow>
        )}
      </>
    ),
  }
}
/** The name the grant goes by, for both sides. */
export function LabelRow({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { t } = useTranslation(['agentShares'])
  return (
    <SettingsRow label={t('agentShares:field.label')}>
      <TextField
        aria-label={t('agentShares:field.label')}
        value={value}
        maxLength={128}
        onChange={(event) => onChange(event.target.value)}
      />
    </SettingsRow>
  )
}

export function GrantState({ state }: { state: AgentShares['published'][number]['state'] }) {
  const { t } = useTranslation(['agentShares'])
  return (
    <StatusPill status={state === 'active' ? 'done' : 'offline'}>
      {t(`agentShares:state.${state}`)}
    </StatusPill>
  )
}

const Problem = ({ feedback }: { feedback: Feedback | undefined }) =>
  feedback && feedback.status !== 'done' ? (
    <Banner status={feedback.status}>{feedback.text}</Banner>
  ) : null

/** Choosing what to grant to whom (`fields`), then what it means (`children`) before it is sent;
 * going back keeps what was chosen. */
export function GrantSheet({
  title,
  open,
  onClose,
  confirming,
  onConfirming,
  ready,
  fields,
  onGrant,
  commands: { busy, feedback, setFeedback },
  children,
}: {
  title: string
  open: boolean
  onClose(): void
  confirming: boolean
  onConfirming(confirming: boolean): void
  ready: boolean
  fields: ReactNode
  /** Sends the grant; true once the server has it. */
  onGrant(): Promise<boolean>
  commands: Commands
  children: ReactNode
}) {
  const { t } = useTranslation(['agentShares', 'common'])
  const form = useId()
  const turn = (next: boolean) => {
    setFeedback(undefined)
    onConfirming(next)
  }
  return (
    <Sheet
      title={title}
      width={560}
      open={open}
      onClose={() => {
        if (!busy) onClose()
      }}
      actions={
        confirming ? (
          <>
            <Button disabled={busy} onClick={() => turn(false)}>
              {t('agentShares:back')}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() =>
                void onGrant().then((sent) => {
                  if (sent) onClose()
                })
              }
            >
              {t('agentShares:publishAction')}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{t('common:action.cancel')}</Button>
            <Button type="submit" form={form} variant="primary" disabled={!ready}>
              {t('agentShares:continue')}
            </Button>
          </>
        )
      }
    >
      <Problem feedback={feedback} />
      {confirming ? (
        <div className={styles.grantRisks}>{children}</div>
      ) : (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault()
            turn(true)
          }}
        >
          <SettingsGroup data-frost-children>{fields}</SettingsGroup>
        </form>
      )}
    </Sheet>
  )
}

/** Asks before a grant is ended; `children` says what ends with it and what stays. */
export function RevokeSheet({
  label,
  onClose,
  onRevoke,
  commands: { busy, feedback },
  children,
}: {
  /** The grant to end by its name; undefined while none is asked about. */
  label: string | undefined
  onClose(): void
  /** Sends the revocation; true once the server has it. */
  onRevoke(): Promise<boolean>
  commands: Commands
  children: ReactNode
}) {
  const { t } = useTranslation(['agentShares', 'common'])
  return (
    <Sheet
      title={t('agentShares:revokeTitle', { name: label ?? '' })}
      open={label !== undefined}
      onClose={() => {
        if (!busy) onClose()
      }}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t('common:action.cancel')}
          </Button>
          <Button
            variant="destructive"
            loading={busy}
            onClick={() =>
              void onRevoke().then((sent) => {
                if (sent) onClose()
              })
            }
          >
            {t('agentShares:confirmRevoke')}
          </Button>
        </>
      }
    >
      <Problem feedback={feedback} />
      {children}
    </Sheet>
  )
}
