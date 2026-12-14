import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { Plugin, PluginConfig, PluginScope } from '../../shared/plugins'
import {
  Banner,
  Button,
  Segmented,
  Sheet,
  Spinner,
  TextArea,
  TextField,
  Toggle,
} from '../components/Controls'
import { ClientProblem, problemText, unwrap } from '../queries/client'
import { useTranslation, t } from '../i18n'
import about from './About.module.css'
import styles from './PluginSettings.module.css'

function problem(code: string) {
  switch (code) {
    case 'capability_denied':
      return t('about:managePlugins')
    case 'operation_unavailable':
      return t('about:schemaUnavailable')
    case 'state_mismatch':
      return t('about:invalidOwner')
    case 'validation_error':
      return t('about:pluginInvalid')
    case 'version_conflict':
      return t('about:pluginConflict')
    default:
      return problemText(code)
  }
}

const pluginStates = [
  'pending_approval',
  'approved',
  'registered',
  'starting',
  'running',
  'stopping',
  'disabled',
  'failed',
  'invalid',
] as const

type Target = { id: string; name: string; administrator: string }

export function PluginSettings({
  id,
  name,
  administrator,
}: Omit<Target, 'administrator'> & { administrator?: string }) {
  const { t } = useTranslation(['about', 'common'])
  const [selected, setSelected] = useState<Plugin>()
  const [denied, setDenied] = useState<string>()
  const cache = useQueryClient()
  function loseAccess(code: string) {
    setSelected(undefined)
    setDenied(code)
    cache.removeQueries({ queryKey: [id, 'plugin-config', administrator] })
    cache.removeQueries({ queryKey: [id, 'plugins', administrator] })
    void cache.invalidateQueries({ queryKey: [id, 'me'] })
  }
  const plugins = useQuery({
    queryKey: [id, 'plugins', administrator],
    enabled: !!administrator && !denied,
    queryFn: () => window.yuki.client.plugins.list(id).then(unwrap),
    gcTime: 0,
    retry: false,
  })
  if (denied)
    return (
      <Banner status="failed">
        {problem(denied)}
        <Button onClick={() => setDenied(undefined)}>{t('common:action.retry')}</Button>
      </Banner>
    )
  if (!administrator) return <p className={about.description}>{t('about:managePlugins')}</p>
  return (
    <>
      <h2 className={about.sectionTitle}>{t('about:plugins', { name })}</h2>
      {plugins.isPending && <Spinner />}
      {plugins.error && (
        <Banner status="failed">
          {plugins.error instanceof ClientProblem
            ? problem(plugins.error.code)
            : plugins.error.message}
          <Button onClick={() => void plugins.refetch()}>{t('common:action.retry')}</Button>
        </Banner>
      )}
      {plugins.isSuccess && !plugins.data.length && (
        <p className={about.description}>{t('about:noPlugins')}</p>
      )}
      {plugins.isSuccess &&
        plugins.data.map((plugin) => (
          <article key={plugin.plugin_id} className={styles.plugin}>
            <div>
              <h3>{plugin.name}</h3>
              <div className={styles.meta}>
                {plugin.plugin_id} · {plugin.version}
              </div>
              <div className={styles.meta}>
                {plugin.enabled ? t('about:pluginEnabled') : t('about:pluginDisabled')} ·{' '}
                {(pluginStates as readonly string[]).includes(plugin.status)
                  ? t(`about:pluginStates.${plugin.status as (typeof pluginStates)[number]}`)
                  : plugin.status}
                {plugin.error_category && <> · {plugin.error_category}</>}
              </div>
            </div>
            <Button onClick={() => setSelected(plugin)}>{t('about:configure')}</Button>
          </article>
        ))}
      {plugins.isSuccess && selected && (
        <PluginEditor
          key={administrator}
          id={id}
          name={name}
          administrator={administrator}
          plugin={selected}
          loseAccess={loseAccess}
          close={() => setSelected(undefined)}
        />
      )}
    </>
  )
}

type Draft = Record<string, string>
function Fields({
  config,
  changes,
  change,
  disabled,
}: {
  config: PluginConfig
  changes: Draft
  change: (key: string, value: string) => void
  disabled: boolean
}) {
  const { t } = useTranslation(['about'])
  const { schema, values } = config
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([key, field]) => {
        const value = Object.hasOwn(changes, key)
          ? changes[key]
          : !Object.hasOwn(values, key)
            ? ''
            : field.type === 'string'
              ? String(values[key])
              : JSON.stringify(values[key], null, 2)
        const input = {
          'aria-label': key,
          disabled,
          value,
          onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            change(key, event.target.value),
        }
        return (
          <div className={styles.field} key={key}>
            <div>
              {key}{' '}
              <span className={styles.meta}>
                {field.type ?? 'JSON'} {schema.required?.includes(key) && t('about:pluginRequired')}
              </span>
            </div>
            {field.description && <span className={styles.meta}>{field.description}</span>}
            {field.type === 'boolean' && value !== '' ? (
              <Toggle
                label={key}
                disabled={disabled}
                checked={value === 'true'}
                onChange={(checked) => change(key, String(checked))}
              />
            ) : field.type === 'number' || field.type === 'integer' ? (
              <TextField {...input} />
            ) : (
              <TextArea {...input} rows={field.type === 'string' ? 2 : 4} spellCheck={false} />
            )}
          </div>
        )
      })}
      <details>
        <summary>{t('about:schema')}</summary>
        <pre>{JSON.stringify(schema, null, 2)}</pre>
      </details>
    </>
  )
}

const globalScope: PluginScope = { scope_type: 'global', owner_id: null }

function PluginEditor({
  id,
  name,
  administrator,
  plugin,
  close,
  loseAccess,
}: Target & { plugin: Plugin; close: () => void; loseAccess: (code: string) => void }) {
  const { t } = useTranslation(['about', 'common'])
  const [scope, setScope] = useState(globalScope)
  const [owner, setOwner] = useState('')
  const [changes, setChanges] = useState<Draft>({})
  // Editing replaces the draft. Keep only the request IDs submitted for this exact draft.
  const submitted = useRef(new Set<string>())
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<number>()
  const identity = plugin.plugin_id
  const api = window.yuki.client.plugins
  const config = useQuery({
    queryKey: [id, 'plugin-config', administrator, identity, scope],
    enabled: scope.scope_type === 'global' || !!scope.owner_id,
    queryFn: () => api.read(id, identity, scope).then(unwrap),
    // A background refetch must not replace the revision under an open draft.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const busy = submitting || config.isRefetching
  const document = config.data
  // Only request identifiers survive closing the sheet or restarting the renderer.
  // A different Yuki, principal, plugin or owner never resumes the same request.
  const pendingKey = JSON.stringify([
    'plugin-save',
    id,
    administrator,
    identity,
    scope.scope_type,
    scope.owner_id,
  ])
  const pending = () => JSON.parse(localStorage.getItem(pendingKey) ?? '[]') as string[]
  function remember(ids: string[]) {
    if (ids.length) localStorage.setItem(pendingKey, JSON.stringify(ids))
    else localStorage.removeItem(pendingKey)
  }
  function report(code: string) {
    if (code === 'capability_denied' || code === 'unauthenticated') loseAccess(code)
    else setError(code)
  }
  function reset() {
    submitted.current.clear()
    setSaved(undefined)
    setError('')
    setChanges({})
  }
  async function confirmed(request: string, revision: number) {
    remember(pending().filter((item) => item !== request))
    setSaved(revision)
    if (!submitted.current.has(request) && Object.keys(changes).length) return
    submitted.current.clear()
    setChanges({})
    await config.refetch()
  }
  function failed(request: string, code: string) {
    remember(pending().filter((item) => item !== request))
    submitted.current.delete(request)
    report(code)
  }
  async function check(request: string) {
    const result = await api.receipt(id, request)
    if (!result.ok) {
      report(result.code === 'not_found' ? '' : result.code)
      return
    }
    const receipt = result.value
    if (
      receipt.status === 'succeeded' &&
      receipt.result_resource_id === identity &&
      receipt.result_revision !== null
    ) {
      await confirmed(request, receipt.result_revision)
    } else if (receipt.status === 'failed' || receipt.status === 'cancelled') {
      failed(request, receipt.error_category ?? 'failed')
    }
  }
  async function submit() {
    if (!document) return
    const values = { ...document.values }
    for (const [key, text] of Object.entries(changes)) {
      try {
        values[key] = document.schema.properties?.[key]?.type === 'string' ? text : JSON.parse(text)
      } catch {
        setError('json:' + key)
        return
      }
    }
    const request = crypto.randomUUID()
    remember([...pending(), request])
    submitted.current.add(request)
    const result = await api.save(id, identity, {
      request_id: request,
      expected_revision: document.revision,
      scope_type: document.scope_type,
      owner_id: document.owner_id,
      values,
    })
    if (result.ok && result.value?.success && result.value.resource_id === identity) {
      await confirmed(request, result.value.revision)
    } else if (
      !result.ok &&
      !['transport_unknown', 'unknown', 'invalid_response'].includes(result.code)
    ) {
      failed(request, result.code)
    } else {
      await check(request)
    }
  }
  async function run(action: () => Promise<void>) {
    setSaved(undefined)
    setError('')
    setSubmitting(true)
    try {
      await action()
    } catch {
      setError('transport_unknown')
    } finally {
      setSubmitting(false)
    }
  }
  const readError = config.error instanceof ClientProblem ? config.error.code : undefined
  return (
    <Sheet
      open
      title={t('about:pluginTitle', { name, plugin: plugin.name })}
      width={560}
      onClose={() => {
        if (!busy) close()
      }}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            {t('common:action.close')}
          </Button>
          {document && !config.error && (
            <Button variant="primary" loading={busy} onClick={() => void run(submit)}>
              {t('common:action.save')}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.form}>
        <span className={styles.meta}>
          {identity} · {plugin.version}
        </span>
        <Segmented
          kind="radio"
          label={t('about:pluginScope')}
          value={scope.scope_type}
          disabled={busy}
          items={(['global', 'user', 'group'] as const).map((value) => ({
            value,
            label: t(`about:${value}`),
          }))}
          onChange={(scope_type) => {
            reset()
            setOwner('')
            setScope({ scope_type, owner_id: null })
          }}
        />
        {scope.scope_type !== 'global' && (
          <div className={styles.owner}>
            <TextField
              disabled={busy}
              aria-label={t(scope.scope_type === 'user' ? 'about:personId' : 'about:spaceId')}
              placeholder={t(scope.scope_type === 'user' ? 'about:personId' : 'about:spaceId')}
              value={owner}
              onChange={(event) => {
                reset()
                setOwner(event.target.value)
                setScope({ ...scope, owner_id: null })
              }}
            />
            <Button
              disabled={busy || !owner.trim()}
              onClick={() => setScope({ ...scope, owner_id: owner.trim() })}
            >
              {t('about:load')}
            </Button>
          </div>
        )}
        {config.isLoading && <Spinner />}
        {config.error && (
          <Banner status="failed">
            {readError === 'validation_error'
              ? t('about:invalidOwner')
              : readError
                ? problem(readError)
                : config.error.message}
            <Button onClick={() => void config.refetch()}>{t('common:action.retry')}</Button>
          </Banner>
        )}
        {saved !== undefined && (
          <Banner status="done">
            {Object.keys(changes).length
              ? t('about:pluginPrevious', { revision: saved })
              : t('about:pluginSaved', { revision: saved })}
          </Banner>
        )}
        {!busy &&
          pending().map((request) => (
            <Banner key={request} status="unknown">
              {t('about:pluginUnknown', { request })}
              <Button onClick={() => void run(() => check(request))}>
                {t('about:checkPluginRequest')}
              </Button>
            </Banner>
          ))}
        {error && (
          <Banner status="failed">
            {error.startsWith('json:')
              ? t('about:invalidJson', { key: error.slice(5) })
              : error === 'failed'
                ? t('about:pluginFailed')
                : problem(error)}
            {error === 'version_conflict' && (
              <Button
                onClick={() => {
                  reset()
                  void config.refetch()
                }}
              >
                {t('about:discardAndReload')}
              </Button>
            )}
          </Banner>
        )}
        {document && !config.error && (
          <>
            <span className={styles.meta}>
              {t('about:pluginRevision', { revision: document.revision })}
              {document.owner_id && <> · {document.owner_id}</>}
            </span>
            <span className={styles.meta}>{t('about:pluginNote')}</span>
            {!document.valid && <Banner status="waiting">{t('about:pluginInvalid')}</Banner>}
            <Fields
              config={document}
              changes={changes}
              disabled={busy}
              change={(key, value) => {
                submitted.current.clear()
                setSaved(undefined)
                setError('')
                setChanges({ ...changes, [key]: value })
              }}
            />
          </>
        )}
      </div>
    </Sheet>
  )
}
