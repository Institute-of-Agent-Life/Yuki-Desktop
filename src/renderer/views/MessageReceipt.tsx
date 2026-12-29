import { useSessionReads } from '../state/workspace'
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Connection, OriginalRequest, OutboxItem, PublicEvent } from '../../shared/api'
import type { MessageReference } from '../../shared/message'
import { receiptChanged } from '../../shared/sync'
import { Button, Sheet } from '../components/Controls'
import { useTranslation } from '../i18n'
import { unwrap, problemText } from '../queries/client'
import { refreshExact } from '../queries/refresh'
import { linkedState } from './work-state'
import styles from './Conversation.module.css'

interface Props {
  connection: Connection
  receipt?: OutboxItem
  eventId?: number
  events: PublicEvent[]
  close(): void
  open(workId: string): void
  jump(source: MessageReference): void
}

// A's UUID and B's event ID both resolve to the same authorized request. Neither path
// calls outbox.verify(), which may send a draft or re-submit an interrupted request.
export function MessageReceipt({ connection, receipt, eventId, events, close, open, jump }: Props) {
  const { t } = useTranslation(['conversation', 'common', 'works'])
  const { characterId: id, conversationId, bindingId, personId, deviceId } = connection
  const query = useQueryClient()
  const requestId = receipt?.requestId
  const draft = receipt?.state === 'draft'
  const key = [
    id,
    'message-receipt',
    personId,
    bindingId,
    deviceId,
    conversationId,
    requestId,
    eventId,
  ]
  const detail = useQuery({
    queryKey: key,
    gcTime: 0,
    retry: false,
    enabled: useSessionReads().enabled && !draft,
    queryFn: async () => {
      const source = unwrap(
        await window.yuki.client.read<OriginalRequest>(
          id,
          requestId ? { kind: 'request', requestId } : { kind: 'event-request', eventId: eventId! },
        ),
      )
      if (!source.found) return null
      if (
        source.operation_kind !== 'message' ||
        source.target !== conversationId ||
        (eventId !== undefined && source.event_id !== eventId) ||
        (receipt && source.payload_hash !== receipt.payloadHash)
      )
        throw new Error(problemText('request_conflict'))
      return source
    },
  })
  const source = detail.error ? undefined : detail.data
  const works = detail.data?.works ?? (detail.data?.work ? [detail.data.work] : [])
  useEffect(() => {
    if (draft) return
    return window.yuki.client.onHint((owner, kind, data) => {
      if (owner !== id) return
      if (
        kind === 'sync' ||
        receiptChanged(kind, data, 'delivery') ||
        (kind === 'conversation' &&
          (data as { conversation_id: string }).conversation_id === conversationId) ||
        (kind === 'work' &&
          works.some((item) => item.work_id === (data as { work_id: string }).work_id))
      )
        refreshExact(query, key)
    })
  }, [query, key, id, conversationId, works, draft])
  const outputs = source?.result_event_ids ?? []
  const visible = new Map(events.map((event) => [event.event_id, event]))
  const destinations = new Map<number, string>()
  for (const delivery of source?.deliveries ?? [])
    for (const part of delivery.parts)
      if (part.event_id && part.conversation_id)
        destinations.set(part.event_id, part.conversation_id)
  return (
    <Sheet
      title={t('conversation:receipt.title')}
      open
      onClose={close}
      actions={
        <>
          {!draft && (
            <Button onClick={() => void detail.refetch()}>{t('common:action.reload')}</Button>
          )}
          <Button onClick={close}>{t('common:action.close')}</Button>
        </>
      }
    >
      <div className={styles.receipt}>
        {draft ? (
          <p>{t('conversation:receipt.whenOnline')}</p>
        ) : detail.isPending ? (
          <p>{t('common:reading')}</p>
        ) : !source ? (
          <p>
            {receipt?.state === 'submitted'
              ? t('conversation:receipt.unconfirmed')
              : t('conversation:receipt.unavailable')}
          </p>
        ) : (
          <>
            <p>
              <strong>{t('conversation:receipt.accepted')}</strong>
            </p>
            <p>{t(`conversation:receipt.turn.${source.turn?.state ?? 'unknown'}`)}</p>
            {source.problem_code && <p>{problemText(source.problem_code)}</p>}
            {source.deliveries?.map((delivery, index) => (
              <section key={index}>
                <strong>{t('conversation:receipt.delivery', { index: index + 1 })}</strong>
                {delivery.parts.map((part) => (
                  <p key={part.index}>
                    {t('conversation:receipt.part', {
                      index: part.index + 1,
                      status: t(`conversation:receipt.parts.${part.status}`),
                    })}
                  </p>
                ))}
              </section>
            ))}
            {outputs.length > 0 && (
              <section>
                <strong>{t('conversation:receipt.outputs')}</strong>
                {outputs.map((output) => {
                  const event = visible.get(output)
                  // An answer can be sent to another authorized entry, e.g. a QQ
                  // conversation. Never guess a destination for a legacy event ID.
                  const destination = event?.conversation_id ?? destinations.get(output)
                  if (!destination)
                    return (
                      <p key={output}>{t('conversation:receipt.confirmedId', { id: output })}</p>
                    )
                  return (
                    <button
                      data-receipt-output={output}
                      key={output}
                      type="button"
                      onClick={() => {
                        close()
                        jump({ conversationId: destination, eventId: output })
                      }}
                    >
                      {event?.content ||
                        event?.attachments.map((part) => part.filename).join(' · ') ||
                        t('conversation:receipt.output', { id: output })}
                    </button>
                  )
                })}
              </section>
            )}
            {works.length > 0 && (
              <section>
                <strong>{t('conversation:receipt.works')}</strong>
                {works.map((work, index) => {
                  const state = linkedState(work.state)
                  return (
                    <button
                      data-receipt-work
                      key={work.work_id}
                      type="button"
                      onClick={() => {
                        close()
                        open(work.work_id)
                      }}
                    >
                      {t('conversation:receipt.work', {
                        index: index + 1,
                        state: state ? t(`works:state.${state}`) : work.state,
                      })}
                    </button>
                  )
                })}
              </section>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}
