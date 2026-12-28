import type { TFunction } from 'i18next'
import type { components } from '../../shared/admin-contract.gen'
import type { ModelBundle, ModelDocument, ModelProfile } from '../../shared/models'
import source from '../../shared/locales/zh-Hant/models'

export type ModelSave = (
  document: ModelDocument,
  keys?: Record<string, string>,
  saved?: () => void,
) => void
export const modelSlug = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9_.-]/g, (character) =>
      character.codePointAt(0)! > 127 ? `u${character.codePointAt(0)!.toString(16)}` : '-',
    )
    .replace(/^-+|-+$/g, '')

export function newKeyAlias(document: ModelDocument, name: string) {
  const aliases = new Set([
    ...Object.values(document.profiles).map((profile) => profile.api_key_env),
    ...Object.values(document.semantic_observation?.connections ?? {}).map(
      (connection) => connection.api_key_env,
    ),
    document.embedding?.api_key_env,
    document.vision?.api_key_env,
    document.asr?.api_key_env,
    document.search?.tavily_api_key_env,
  ])
  const base = `YUKI_KEY_${modelSlug(name)
    .replace(/[^a-z0-9_]/g, '_')
    .toUpperCase()}`
  let alias = base,
    suffix = 2
  while (aliases.has(alias)) alias = `${base}_${suffix++}`
  return alias
}

// The image API uses a model's connection, never subscription credentials or chat history.
const drawing: components['schemas']['ModelTask'] = 'image_generation'

/** Keep explicit search connections selectable independently of in-chat search capability. */
export const taskProfiles = (data: Extract<ModelBundle, { valid: true }>, task: string) => {
  const { profiles } = data.document,
    searching = [
      data.document.search_connection,
      ...Object.values(profiles).map((profile) => profile.search_connection),
    ]
  return Object.entries(profiles).filter(
    ([id, profile]) =>
      (task === 'search' && searching.includes(id)) ||
      ((task !== drawing || !profile.oauth_account) &&
        data.task_requirements[task]!.every((capability) =>
          profile.capabilities?.includes(capability),
        )),
  )
}

export const withFallback = (document: ModelDocument, task: string) =>
  (document.fallbacks?.[task]?.length ?? 0) > 0

/**
 * Whether one model may take over from another. Tool results written for Chat Completions
 * cannot be continued by the other protocols, so the server refuses that order.
 */
const mayFollow = (document: ModelDocument, task: string, head: string, other: string) =>
  other !== head &&
  (task === drawing
    ? !document.profiles[other]!.oauth_account
    : document.profiles[head]!.protocol === 'chat_completions' ||
      document.profiles[other]!.protocol !== 'chat_completions')

export const fallbackProfiles = (
  data: Extract<ModelBundle, { valid: true }>,
  task: string,
  head: string,
) => taskProfiles(data, task).filter(([id]) => mayFollow(data.document, task, head, id))

/** One task on another model, keeping the fallbacks that may follow it. */
export function routed(document: ModelDocument, task: string, id: string): ModelDocument {
  const routes = { ...document.routes }
  const fallbacks = { ...document.fallbacks }
  if (id) {
    routes[task] = id
    fallbacks[task] = (fallbacks[task] ?? []).filter((other) =>
      mayFollow(document, task, id, other),
    )
  } else {
    delete routes[task]
    delete fallbacks[task]
  }
  return { ...document, routes, fallbacks }
}

/** What the setup of a subscription asks for, besides its model. */
export interface PlanChoice {
  effort: NonNullable<ModelProfile['reasoning_effort']>
  /** `native`, `bridge:` and the profile that searches, or '' for what the profile has. */
  search: string
  fallback: string
  limit: number | null
}

/** The profile already made for one of the subscription's models. */
export const planProfile = (document: ModelDocument, account: string, model: string) =>
  Object.keys(document.profiles).find((id) => {
    const profile = document.profiles[id]!
    return profile.oauth_account === account && profile.model === model
  })

/**
 * Who searches the web for the profile's chat, as `PlanChoice.search` names it. A profile that
 * still searches inside the chat request reads as `native` and is moved off it when saved.
 */
export function planSearch({ search_mode, search_connection }: ModelProfile, id: string) {
  if (search_mode === 'native') return 'native'
  if (!search_connection || (search_mode && search_mode !== 'bridge')) return ''
  return search_connection === id ? 'native' : `bridge:${search_connection}`
}

/**
 * The subscription's own search also runs in a request of its own: OpenAI shows results only
 * to the request that searched, and Yuki takes back an answer whose sources are gone.
 */
const searching = (profile: ModelProfile, id: string, search: string): ModelProfile =>
  search && (profile.search_mode || planSearch(profile, id) !== search)
    ? {
        ...profile,
        search_mode: 'bridge',
        search_connection: search === 'native' ? id : search.slice('bridge:'.length),
      }
    : profile

/** The chat on a subscription's model, with what takes over from it and its weekly limit. */
export function planDocument(
  document: ModelDocument,
  account: string,
  ready: ModelProfile,
  { effort, search, fallback, limit }: PlanChoice,
): ModelDocument {
  const task = 'chat_agent',
    profiles = { ...document.profiles },
    chain = document.fallbacks?.[task] ?? []
  // A profile already made for this model keeps what else was tuned in it.
  let id = planProfile(document, account, ready.model!)
  if (!id) {
    const base = `chatgpt-${modelSlug(ready.model!)}`
    id = base
    for (let suffix = 2; id in profiles; suffix++) id = `${base}-${suffix}`
    profiles[id] = { ...ready, oauth_account: account }
  }
  profiles[id] = searching({ ...profiles[id]!, reasoning_effort: effort }, id, search)
  return {
    ...routed({ ...document, profiles }, task, id),
    fallbacks: {
      ...document.fallbacks,
      [task]: fallback && fallback === chain[0] ? chain : fallback ? [fallback] : [],
    },
    oauth_accounts: {
      ...document.oauth_accounts,
      [account]: { ...document.oauth_accounts?.[account], weekly_credit_limit: limit },
    } as ModelDocument['oauth_accounts'],
  }
}

export const modelTaskLabel = (t: TFunction<['models']>, task: string) =>
  Object.hasOwn(source.task, task) ? t(`models:task.${task as keyof typeof source.task}`) : task

export function modelProfileLabel(
  t: TFunction<['models']>,
  locale: string,
  data: Extract<ModelBundle, { valid: true }>,
  id: string,
) {
  const profile = data.document.profiles[id]!,
    name = String(profile.model),
    address = profile.base_url,
    presets = data.provider_presets.filter(
      (preset) => preset.provider === profile.provider && preset.protocol === profile.protocol,
    ),
    provider = profile.oauth_account
      ? t('models:plan.title')
      : ((presets.find((preset) => preset.default_base_url === address) ?? presets[0])
          ?.display_name ?? profile.provider!),
    peers = Object.entries(data.document.profiles).filter(
      ([, other]) => String(other.model) === name && other.provider === profile.provider,
    ),
    detail = [provider]
  if (peers.some(([, other]) => other.protocol !== profile.protocol)) detail.push(profile.protocol!)
  if (
    peers.some(([, other]) => other.default_max_output_tokens !== profile.default_max_output_tokens)
  ) {
    const tokens = profile.default_max_output_tokens
    if (tokens !== undefined)
      detail.push(t('models:outputTokens', { count: tokens, value: tokens.toLocaleString(locale) }))
  }
  if (
    peers.filter(
      ([, other]) =>
        other.protocol === profile.protocol &&
        other.default_max_output_tokens === profile.default_max_output_tokens,
    ).length > 1
  ) {
    const uses = Object.entries(data.document.routes)
      .filter(([, value]) => value === id)
      .map(([task]) => modelTaskLabel(t, task))
    detail.push(...uses)
  }
  return { name, detail: detail.join(' · ') }
}
