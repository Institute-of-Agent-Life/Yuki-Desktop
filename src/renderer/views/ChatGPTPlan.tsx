import { useId, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { components } from '../../shared/admin-contract.gen'
import type { ModelBundle, PlanAccount } from '../../shared/models'
import {
  Banner,
  Button,
  Select,
  SettingsGroup,
  SettingsRow,
  Sheet,
  Spinner,
  TextField,
} from '../components/Controls'
import { ClientProblem, unwrap } from '../queries/client'
import { useDisplayTime } from '../state/time'
import { useTranslation } from '../i18n'
import source from '../../shared/locales/zh-Hant/models'
import { probeErrorText } from './ModelProbes'
import {
  modelProfileLabel,
  planDocument,
  planProfile,
  planSearch,
  taskProfiles,
  withFallback,
  type ModelSave,
} from './model-document'
import styles from './ModelSettings.module.css'

type Bundle = Extract<ModelBundle, { valid: true }>
type Usage = NonNullable<PlanAccount['usage']>
const TASK = 'chat_agent'
const EFFORTS: components['schemas']['ReasoningEffort'][] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

function UsageRow({ usage, manage }: { usage: Usage; manage: string }) {
  const { t, i18n } = useTranslation(['models'])
  const { date } = useDisplayTime()
  const credits = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 0 }),
    limit = usage.limit,
    values = { used: credits.format(usage.credits), date: date(usage.resets_at) }
  return (
    <SettingsRow
      label={t('models:plan.week')}
      description={
        <>
          {limit === null
            ? t('models:plan.used', values)
            : t(usage.credits >= limit ? 'models:plan.reached' : 'models:plan.usedOf', {
                ...values,
                limit: credits.format(limit),
              })}
          {usage.unreported_calls > 0 && (
            <> {t('models:plan.unreported', { count: usage.unreported_calls })}</>
          )}
        </>
      }
    >
      <Button onClick={() => void window.yuki.client.external(manage)}>
        {t('models:plan.manage')}
      </Button>
    </SettingsRow>
  )
}

/** How the account's model answers and searches, what takes over, and how much it may use. */
function PlanSetup({
  data,
  account,
  characterId,
  busy,
  pending,
  save,
  feedback,
  close,
}: {
  data: Bundle
  account: string
  characterId: string
  busy: boolean
  pending: boolean
  save: ModelSave
  feedback: ReactNode
  close(): void
}) {
  const { t, i18n } = useTranslation(['models', 'common'])
  const field = useId()
  const document = data.document,
    current = document.profiles[document.routes[TASK]!],
    onPlan = current?.oauth_account === account
  const listed = useQuery({
    queryKey: ['desktop', 'models', characterId, 'plan-models', account],
    queryFn: () =>
      window.yuki.client.models.discover(characterId, { oauth_account: account }).then(unwrap),
    retry: false,
  })
  const offered = new Set(listed.data?.models?.map((model) => model.id)),
    ready = data.plan_profiles.filter((profile) => offered.has(profile.model!))
  // Another protocol cannot continue the tool results of Chat Completions.
  const others = taskProfiles(data, TASK).filter(([, item]) => item.oauth_account !== account),
    spares = others.filter(([, item]) => item.protocol !== 'chat_completions')
  // Automatic search is resolved at runtime. Keep the existing chat and its fallbacks
  // selectable for a separate search request even when the saved document has no override.
  const chat = new Set([document.routes[TASK], ...(document.fallbacks?.[TASK] ?? [])])
  const searchers = [
    ...new Map([...taskProfiles(data, 'search'), ...spares.filter(([id]) => chat.has(id))]),
  ].filter(([, item]) => item.oauth_account !== account)
  // Not chosen here yet: what the model's own profile says.
  const [effort, setEffort] = useState<(typeof EFFORTS)[number]>(),
    [search, setSearch] = useState<string>()
  const [chosen, setChosen] = useState(onPlan ? current.model! : ''),
    [fallback, setFallback] = useState(
      onPlan
        ? (document.fallbacks?.[TASK]?.[0] ?? '')
        : (spares.find(([id]) => id === document.routes[TASK])?.[0] ?? ''),
    ),
    [limit, setLimit] = useState(
      String(document.oauth_accounts?.[account]?.weekly_credit_limit ?? ''),
    )
  const profile = ready.find((item) => item.model === chosen) ?? ready[0],
    made = profile && planProfile(document, account, profile.model!),
    tuned = made ? document.profiles[made]! : undefined,
    thinks = effort ?? (tuned ?? profile)?.reasoning_effort ?? 'medium',
    searches = search ?? (tuned ? planSearch(tuned, made!) : 'self'),
    locked = busy || pending
  return (
    <Sheet
      title={t('models:plan.offer')}
      open
      width={520}
      onClose={() => {
        if (!locked) close()
      }}
      actions={
        <>
          <Button disabled={locked} onClick={close}>
            {t('common:action.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={pending || !profile}
            onClick={() =>
              save(
                planDocument(document, account, profile!, {
                  effort: thinks,
                  search: searches,
                  fallback,
                  limit: limit ? Number(limit) : null,
                }),
                undefined,
                close,
              )
            }
          >
            {t('common:action.save')}
          </Button>
        </>
      }
    >
      {feedback}
      {listed.isPending ? (
        <Spinner />
      ) : listed.error || listed.data.error_category || !profile ? (
        <Banner status="failed">
          {listed.error
            ? listed.error.message
            : listed.data!.error_category
              ? probeErrorText(t, listed.data!.error_category)
              : t('models:plan.noModels')}
        </Banner>
      ) : (
        <fieldset className={`${styles.editor} ${styles.formFields}`} disabled={locked}>
          <label className={styles.formField}>
            {t('models:plan.model')}
            <Select value={profile.model} onChange={(event) => setChosen(event.target.value)}>
              {ready.map((item) => (
                <option key={item.model} value={item.model}>
                  {item.model}
                </option>
              ))}
            </Select>
          </label>
          <div className={styles.formField}>
            <label htmlFor={`${field}-effort`}>{t('models:field.reasoning_effort')}</label>
            <Select
              id={`${field}-effort`}
              aria-describedby={`${field}-effort-note`}
              value={thinks}
              onChange={(event) => setEffort(event.target.value as typeof thinks)}
            >
              {EFFORTS.map((level) => (
                <option key={level} value={level}>
                  {t(`models:plan.effort.${level}`)}
                </option>
              ))}
            </Select>
            <small id={`${field}-effort-note`}>{t('models:plan.effortNote')}</small>
          </div>
          <div className={styles.formField}>
            <label htmlFor={`${field}-search`}>{t('models:webSearch')}</label>
            <Select
              id={`${field}-search`}
              aria-describedby={`${field}-search-note`}
              value={searches}
              onChange={(event) => setSearch(event.target.value)}
            >
              <option value="self">{t('models:plan.searchSelf')}</option>
              {(tuned ?? profile)?.capabilities?.includes('native_web_search') && (
                <option value="native">{t('models:plan.searchNative')}</option>
              )}
              {searchers.map(([id]) => {
                const label = modelProfileLabel(t, i18n.language, data, id)
                return (
                  <option key={id} value={`bridge:${id}`}>
                    {label.name} · {label.detail}
                  </option>
                )
              })}
              {searches === '' && <option value="">{t('models:plan.searchKept')}</option>}
            </Select>
            <small id={`${field}-search-note`}>{t('models:plan.searchNote')}</small>
          </div>
          <div className={styles.formField}>
            <label htmlFor={`${field}-fallback`}>{t('models:plan.fallback')}</label>
            <Select
              id={`${field}-fallback`}
              aria-describedby={`${field}-fallback-note`}
              value={fallback}
              onChange={(event) => setFallback(event.target.value)}
            >
              <option value="">{t('models:plan.noFallback')}</option>
              {spares.map(([id]) => {
                const label = modelProfileLabel(t, i18n.language, data, id)
                return (
                  <option key={id} value={id}>
                    {label.name} · {label.detail}
                  </option>
                )
              })}
            </Select>
            <small id={`${field}-fallback-note`}>
              {t(fallback ? 'models:plan.fallbackNote' : 'models:plan.noFallbackNote')}
              {others.length > spares.length && <> {t('models:plan.chatCompletionsNote')}</>}
            </small>
          </div>
          <div className={styles.formField}>
            <label htmlFor={`${field}-limit`}>{t('models:plan.limit')}</label>
            <TextField
              id={`${field}-limit`}
              aria-describedby={`${field}-limit-note`}
              type="number"
              min="1"
              value={limit}
              placeholder={t('models:plan.limitPlaceholder')}
              onChange={(event) => setLimit(event.target.value)}
            />
            <small id={`${field}-limit-note`}>{t('models:plan.limitNote')}</small>
          </div>
        </fieldset>
      )}
    </Sheet>
  )
}

export function ChatGPTPlan({
  data,
  busy,
  pending,
  save,
  feedback,
  characterId,
}: {
  data: Bundle
  busy: boolean
  pending: boolean
  save: ModelSave
  feedback: ReactNode
  characterId: string
}) {
  const { t } = useTranslation(['models', 'common'])
  const cache = useQueryClient()
  const account = Object.keys(data.document.oauth_accounts ?? {})[0] ?? 'main'
  const key = ['desktop', 'models', characterId, 'plan', JSON.stringify(data.revision)]
  const status = useQuery({
    queryKey: key,
    queryFn: () => window.yuki.client.models.account(characterId).then(unwrap),
    retry: false,
  })
  const [waiting, setWaiting] = useState(false),
    [leaving, setLeaving] = useState(false),
    [signingOut, setSigningOut] = useState(false),
    [settingUp, setSettingUp] = useState(false),
    [problem, setProblem] = useState('')
  const view = status.data?.find((item) => item.account.label === account),
    state = view?.account.status ?? 'signed_out',
    head = data.document.routes[TASK]!,
    inUse = data.document.profiles[head]?.oauth_account === account
  const explain = (category: string) =>
    Object.hasOwn(source.plan.problem, category)
      ? t(`models:plan.problem.${category as keyof typeof source.plan.problem}`)
      : category
  const signIn = async () => {
    setWaiting(true)
    setProblem('')
    try {
      const result = unwrap(await window.yuki.client.models.signIn(characterId, account))
      if (result.ok) {
        await cache.invalidateQueries({ queryKey: key })
        if (!inUse) setSettingUp(true)
      } else setProblem(explain(result.error_category!))
    } catch (failure) {
      if (!(failure instanceof ClientProblem && failure.code === 'chatgpt_login_cancelled'))
        setProblem((failure as Error).message)
    } finally {
      setWaiting(false)
    }
  }
  const signOut = async () => {
    setSigningOut(true)
    setProblem('')
    try {
      const result = unwrap(await window.yuki.client.models.signOut(characterId, account))
      if (!result.ok) setProblem(explain(result.error_category!))
      else if (result.revocation_confirmed === false) setProblem(t('models:plan.notRevoked'))
    } catch (failure) {
      setProblem((failure as Error).message)
    } finally {
      setSigningOut(false)
      setLeaving(false)
      await cache.invalidateQueries({ queryKey: key })
    }
  }
  const known = {
    active: [t('models:plan.active'), t(inUse ? 'models:plan.inUse' : 'models:plan.notInUse')],
    needs_login: [t('models:plan.needsLogin'), t('models:plan.needsLoginDescription')],
    plan_disabled: [t('models:plan.disabled'), t('models:plan.disabledDescription')],
    signed_out: [t('models:plan.offer'), t('models:plan.offerDescription')],
  }
  const [label, description] = known[state as keyof typeof known]
  return (
    <>
      <SettingsGroup data-frost-children heading={t('models:plan.title')}>
        <SettingsRow label={label} description={waiting ? t('models:plan.waiting') : description}>
          {waiting ? (
            <Button onClick={() => void window.yuki.client.models.cancelSignIn()}>
              {t('common:action.cancel')}
            </Button>
          ) : status.isPending ? (
            <Spinner />
          ) : (
            <>
              {state === 'active' ? (
                <Button disabled={busy || pending} onClick={() => setSettingUp(true)}>
                  {t('models:plan.setUp')}
                </Button>
              ) : (
                <Button onClick={() => void signIn()}>
                  {t(state === 'signed_out' ? 'models:plan.signIn' : 'models:plan.signInAgain')}
                </Button>
              )}
              {state !== 'signed_out' && (
                <Button onClick={() => setLeaving(true)}>{t('models:plan.signOut')}</Button>
              )}
            </>
          )}
        </SettingsRow>
        {view?.usage && (inUse || view.usage.credits > 0) && (
          <UsageRow usage={view.usage} manage={view.account.manage_usage_url!} />
        )}
      </SettingsGroup>
      {(problem || status.error) && (
        <Banner status="failed">{problem || status.error!.message}</Banner>
      )}
      {settingUp && (
        <PlanSetup
          data={data}
          account={account}
          characterId={characterId}
          busy={busy}
          pending={pending}
          save={save}
          feedback={feedback}
          close={() => setSettingUp(false)}
        />
      )}
      <Sheet
        title={t('models:plan.signOutTitle')}
        open={leaving}
        onClose={() => setLeaving(false)}
        actions={
          <>
            <Button disabled={signingOut} onClick={() => setLeaving(false)}>
              {t('common:action.cancel')}
            </Button>
            <Button variant="destructive" loading={signingOut} onClick={() => void signOut()}>
              {t('models:plan.signOut')}
            </Button>
          </>
        }
      >
        <p>
          {t(
            !inUse
              ? 'models:plan.signOutUnused'
              : withFallback(data.document, TASK)
                ? 'models:plan.signOutToFallback'
                : 'models:plan.signOutStops',
          )}
        </p>
      </Sheet>
    </>
  )
}
