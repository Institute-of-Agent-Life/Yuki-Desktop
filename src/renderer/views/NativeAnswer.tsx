// Native answers have their own receipts. An approval disappearing from the pending
// list (including while another request owns it) says nothing about our choice.
import { useEffect } from 'react'
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AgentShareAnswerReceipt, AnswerReceipt, NativeAnswerReceipt } from '../../shared/api'
import type { ConnectorTarget } from '../../shared/connector'
import { receiptChanged } from '../../shared/sync'
import { Banner } from '../components/Controls'
import { ClientProblem, unwrap } from '../queries/client'
import { refreshExact } from '../queries/refresh'
import { useTranslation } from '../i18n'

type Choice = { optionId: string } | { response: NonNullable<ConnectorTarget['response']> }
type Target = {
  id: string
  workId?: string
  grantId?: string
  agent?: string
  permission: string
  operationId?: string | null
}
type Result =
  AnswerReceipt['settlement'] | 'occupied' | 'observeOnly' | 'noLongerPending' | { message: string }
interface Attempt extends Target {
  choice: Choice
  requestId: string
  sending: boolean
  result?: Result
}
type Attempts = Record<string, Attempt>
export const attemptKey = ({ workId, grantId, operationId, permission }: Target) =>
  JSON.stringify([workId, grantId, operationId, permission])
// Scoped to the same query client as the original views. Removing a connection
// also forgets its local attempts, including any late replies still in flight.
const attemptsKey = (id: string) => [id, 'native-answers']
export function useAttempts(id: string) {
  return (
    useQuery<Attempts>({ queryKey: attemptsKey(id), queryFn: skipToken, initialData: {} }).data ??
    {}
  )
}
const unsettled = (result: Result | undefined) => result === 'unknown' || result === 'in_flight'
function outcome(receipt: NativeAnswerReceipt | AgentShareAnswerReceipt): Result {
  if (receipt.settlement) return receipt.settlement
  // API 14–21 exposes the Connector's status, without the settlement field.
  if (receipt.error || receipt.status === 'failed') return 'failed'
  return receipt.status === 'response_submitted' ? 'submitted' : 'unknown'
}
function settle(query: QueryClient, attempt: Attempt, result: Result) {
  const key = attemptKey(attempt)
  query.setQueryData<Attempts>(attemptsKey(attempt.id), (current) =>
    current?.[key]?.requestId === attempt.requestId
      ? { ...current, [key]: { ...attempt, sending: false, result } }
      : undefined,
  )
}
export async function answer(query: QueryClient, target: Target, choice: Choice) {
  const { id, workId, permission } = target,
    key = attemptKey(target)
  const previous = query.getQueryData<Attempts>(attemptsKey(id))?.[key]
  if (previous?.sending) return
  const requestId =
    previous &&
    unsettled(previous.result) &&
    JSON.stringify(previous.choice) === JSON.stringify(choice)
      ? previous.requestId
      : crypto.randomUUID()
  const attempt = { ...target, choice, requestId, sending: true }
  query.setQueryData<Attempts>(attemptsKey(id), (current) => ({ ...current, [key]: attempt }))
  let result: Result
  try {
    const command = { ...choice, requestId }
    const receipt = workId
      ? unwrap(await window.yuki.client.nativeAnswer(id, workId, permission, command))
      : (unwrap(
          await window.yuki.client.agentShare(id, {
            action: 'answer',
            permissionId: permission,
            ...command,
          }),
        ) as AgentShareAnswerReceipt)
    result = outcome(receipt)
  } catch (error) {
    const code = error instanceof ClientProblem ? error.code : 'unknown'
    result =
      code === 'request_already_answered'
        ? 'occupied'
        : code === 'observe_only'
          ? 'observeOnly'
          : code === 'not_found'
            ? 'noLongerPending'
            : ['transport_unknown', 'unknown', 'unavailable'].includes(code)
              ? 'unknown'
              : { message: error instanceof Error ? error.message : code }
  }
  settle(query, attempt, result)
  if (workId) refreshExact(query, [id, 'work', workId], [id, 'delegations', 'active'])
  else refreshExact(query, [id, 'agent-share-requests'])
}
export function Outcome({ attempt }: { attempt: Attempt }) {
  const { id, workId, permission, requestId, result } = attempt
  const { t } = useTranslation(['works', 'agentShares'])
  const query = useQueryClient()
  const read = unsettled(result)
  const receipt = useQuery({
    queryKey: [id, 'answer-receipt', requestId],
    queryFn: () =>
      window.yuki.client
        .read<AnswerReceipt>(id, {
          kind: 'answer-receipt',
          workId,
          permissionId: permission,
          requestId,
        })
        .then(unwrap),
    enabled: read,
    retry: false,
    gcTime: 0,
  })
  useEffect(() => {
    if (!read) return
    const fact = receipt.data?.settlement
    if (fact && fact !== 'unknown' && fact !== result) settle(query, attempt, fact)
    return window.yuki.client.onHint((owner, kind, data) => {
      if (
        owner === id &&
        (kind === 'sync' || receiptChanged(kind, data, workId ? 'approvals' : 'agent-shares'))
      )
        refreshExact(query, [id, 'answer-receipt', requestId])
    })
  }, [query, id, workId, requestId, read, attempt, receipt.data, result])
  if (!result) return null
  const text =
    typeof result === 'object'
      ? result.message
      : result === 'submitted'
        ? workId
          ? t('works:delegation.answered', { agent: attempt.agent ?? '' })
          : t('agentShares:answered')
        : result === 'unknown'
          ? workId
            ? t('works:delegation.answerUnconfirmed')
            : t('agentShares:unconfirmed')
          : t(`works:delegation.${result}`)
  return (
    <Banner
      status={
        result === 'submitted'
          ? 'done'
          : result === 'failed' || typeof result === 'object'
            ? 'failed'
            : 'unknown'
      }
    >
      {text}
    </Banner>
  )
}
