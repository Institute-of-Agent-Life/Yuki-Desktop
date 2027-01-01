import type { TFunction } from 'i18next'
import type { PublicEvent } from '../../shared/api'

// The private history endpoint projects interactions on events without a message body.
// Keep platform emoji values out of Markdown and message-reference parsing.
export function interactionText(t: TFunction<['conversation']>, name: string, event: PublicEvent) {
  const action = event.interaction
  if (!action) return
  if (action.action === 'poke')
    return event.direction === 'inbound'
      ? t('conversation:pokedName', { name })
      : t('conversation:pokedYou')
  return [
    t('conversation:reaction'),
    action.event_id != null && `#${action.event_id}`,
    action.emoji,
  ]
    .filter(Boolean)
    .join(' ')
}
