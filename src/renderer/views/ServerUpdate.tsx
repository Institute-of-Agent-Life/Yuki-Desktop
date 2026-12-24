import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { REQUIRED_API_REVISION, type Connection } from '../../shared/api'
import type { ServerUpdateState } from '../../shared/server-updates'
import {
  Banner,
  Button,
  Disclosure,
  SettingsGroup,
  SettingsRow,
  Sheet,
} from '../components/Controls'
import { useTranslation } from '../i18n'
import { problemText, unwrap } from '../queries/client'
import styles from './Settings.module.css'

const repository = 'https://github.com/YuanYeYouTao/Yuki'

export function ServerUpdate({ connection }: { connection: Connection }) {
  const { t } = useTranslation(['connection', 'ssh', 'errors'])
  const id = connection.characterId
  const cache = useQueryClient()
  const key = [id, 'server-updates', connection.baseUrl]
  const info = useQuery({
    queryKey: key,
    queryFn: () => window.yuki.serverUpdates.inspect(id).then(unwrap),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => (query.state.data?.busy ? 2000 : false),
  })
  const [confirm, setConfirm] = useState<ServerUpdateState>()
  const [busy, setBusy] = useState<'check' | 'apply' | 'logs'>()
  const [error, setError] = useState(''),
    [updated, setUpdated] = useState(false)
  const [logs, setLogs] = useState<string>()
  const state = info.data,
    running = state?.running,
    target = state?.target
  const blocked = !!busy || state?.busy || info.isFetching
  const run = async (kind: 'check' | 'apply' | 'logs') => {
    setBusy(kind)
    setError('')
    setUpdated(false)
    setConfirm(undefined)
    try {
      if (kind === 'logs') setLogs(unwrap(await window.yuki.ssh.logs(id)))
      else if (kind === 'check')
        cache.setQueryData(key, unwrap(await window.yuki.serverUpdates.inspect(id, true)))
      else if (confirm) {
        const result = unwrap(await window.yuki.serverUpdates.apply(id, confirm.target.version))
        cache.setQueryData(key, result)
        setUpdated(true)
        await cache.invalidateQueries({
          queryKey: [id],
          predicate: (query) => query.queryKey[1] !== 'server-updates',
        })
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('errors:notCompleted'))
      if (kind === 'apply') void info.refetch()
    } finally {
      setBusy(undefined)
    }
  }
  const currentProtocol = state?.installedProtocol
  const protocolMismatch =
    currentProtocol && target?.connectorProtocol && currentProtocol !== target.connectorProtocol
  const channel = state?.channel
  const open = (suffix: string) => void window.yuki.client.external(repository + suffix)
  const build = !running?.revision
    ? 'unknownBuild'
    : running.revision === target?.revision || running.revision === target?.previousRevision
      ? 'official'
      : running.image.includes(':desktop-')
        ? 'bundledBuild'
        : 'otherBuild'
  return (
    <>
      <SettingsGroup
        data-server-update=""
        data-frost-children
        heading={t('connection:update.title')}
      >
        <SettingsRow
          label={running ? 'Yuki ' + running.version : t('connection:serverVersion')}
          description={
            running
              ? [
                  t(`connection:update.${build}`),
                  running.revision?.slice(0, 12),
                  'API ' + running.api,
                  state?.desktopRequired
                    ? t('errors:client_upgrade_required')
                    : t(
                        running.api < REQUIRED_API_REVISION
                          ? 'connection:update.incompatible'
                          : 'connection:update.compatible',
                      ),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : info.isFetching
                ? t('connection:checking')
                : t('connection:unreachable')
          }
        >
          <Button
            loading={busy === 'check' || info.isFetching}
            disabled={blocked}
            onClick={() => void run('check')}
          >
            {t('connection:update.check')}
          </Button>
        </SettingsRow>
        {(error || info.error || state?.problem) && (
          <Banner status="failed">
            {error || info.error?.message || problemText(state!.problem!)}
          </Banner>
        )}
        {state?.lastVerified && (
          <div style={{ overflowWrap: 'anywhere' }}>
            <SettingsRow
              label={t('connection:update.lastVerified')}
              description={[
                state.lastVerified.version,
                'API ' + state.lastVerified.api,
                state.lastVerified.schema,
                state.lastVerified.revision,
                state.lastVerified.image,
                state.lastVerified.imageId,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          </div>
        )}
        {state?.checkFailed && (
          <Banner status="failed">{t('connection:update.checkFailed')}</Banner>
        )}
        {updated && (
          <p role="status" className={styles.notice}>
            {t('connection:update.completed')}
          </p>
        )}
        {state && target && channel && (
          <>
            <SettingsRow
              label={t(state.latest ? 'connection:update.stable' : 'connection:update.shipped', {
                version: target.version,
              })}
              description={t(`connection:update.${state.action}`)}
            >
              {state.action === 'upgrade' && channel !== 'manual' && (
                <Button
                  variant="primary"
                  loading={busy === 'apply' || state.busy}
                  disabled={blocked}
                  onClick={() => setConfirm(state)}
                >
                  {t('connection:update.title')}
                </Button>
              )}
              <Button onClick={() => open('/releases/tag/v' + target.version)}>
                {t('connection:update.notes')}
              </Button>
            </SettingsRow>
            <SettingsRow
              label={t(`connection:update.channel.${channel}`)}
              description={
                channel === 'manual'
                  ? t('connection:update.manualGuide')
                  : t('connection:update.migration', {
                      from: running?.schema || '—',
                      to: target.schema,
                      api: target.apiRevision,
                    })
              }
            >
              <Button
                onClick={() =>
                  open('/blob/v' + target.version + '/docs/upgrade-' + target.version + '.md')
                }
              >
                {t('connection:update.guide')}
              </Button>
              {channel === 'ssh' && (
                <Button
                  disabled={blocked}
                  loading={busy === 'logs'}
                  onClick={() => void run('logs')}
                >
                  {t('ssh:logs')}
                </Button>
              )}
            </SettingsRow>
            <SettingsRow
              label={t('connection:update.connector', {
                version: target.connectorVersion ?? '—',
                protocol:
                  running?.connectorProtocol &&
                  target.connectorProtocol &&
                  running.connectorProtocol !== target.connectorProtocol
                    ? running.connectorProtocol + ' → ' + target.connectorProtocol
                    : (target.connectorProtocol ?? '—'),
              })}
              description={
                protocolMismatch
                  ? t('connection:update.protocolMismatch', { current: currentProtocol! })
                  : t('connection:update.separate')
              }
            />
            <Disclosure className={styles.section} summary={t('connection:update.details')}>
              <div style={{ overflowWrap: 'anywhere' }}>
                <SettingsRow
                  label={t('connection:serverVersion')}
                  description={
                    [running?.revision, running?.image, running?.imageId]
                      .filter(Boolean)
                      .join(' · ') || '—'
                  }
                />
                <SettingsRow
                  label={t('connection:update.shipped', { version: state.bundledVersion })}
                  description={
                    target.revision ? 'Yuki ' + target.version + ' · ' + target.revision : undefined
                  }
                />
              </div>
            </Disclosure>
          </>
        )}
      </SettingsGroup>
      <Sheet
        title={t('connection:update.title')}
        open={!!confirm}
        onClose={() => setConfirm(undefined)}
        actions={
          <>
            <Button onClick={() => setConfirm(undefined)}>{t('ssh:cancel')}</Button>
            <Button variant="primary" disabled={!!busy} onClick={() => void run('apply')}>
              {t('ssh:confirmUpgrade')}
            </Button>
          </>
        }
      >
        {confirm && (
          <>
            <p>
              {connection.name} · {confirm.running?.version} → {confirm.target.version}
            </p>
            <p>
              {t('ssh:upgradeWarning', { name: connection.name, version: confirm.target.version })}
            </p>
            <p>{t('connection:update.interruption')}</p>
          </>
        )}
      </Sheet>
      <Sheet
        title={t('ssh:logsTitle')}
        open={logs !== undefined}
        onClose={() => setLogs(undefined)}
        actions={<Button onClick={() => setLogs(undefined)}>{t('ssh:close')}</Button>}
      >
        <pre className={styles.terminalOutput}>{logs}</pre>
      </Sheet>
    </>
  )
}
