import { Fragment, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { Sidebar, SidebarGroup, SidebarItem } from 'meniscus-glass/react'
import { backdropUrl, blurBackdrop, importBackdrop, keepBackdrop } from '../materials/backdrop'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft,
  SlidersHorizontal,
  Palette,
  Bell,
  Wrench,
  Server,
  ShieldCheck,
  Download,
  Laptop,
  Snowflake,
  Cpu,
  MessagesSquare,
  Plus,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Connection } from '../../shared/api'
import { UpdatePanel } from '../components/Updates'
import { ApplicationMenu } from '../components/ApplicationMenu'
import { RoleSwitcher } from '../components/RoleSwitcher'
import { EdgeFade, useScrolledUnder } from '../components/EdgeFade'
import { ServerSettings } from './ServerSettings'
import { DeviceSecurity } from './DeviceSecurity'
import { AgentConnector } from './AgentConnector'
import { AgentShares } from './AgentShares'
import { ComputerAccess } from './ComputerAccess'
import { ModelSettings, type ModelPage } from './ModelSettings'
import { Platforms } from './Platforms'
import { LogoutFlow } from './LogoutFlow'
import {
  backdrops,
  chosenBackdrop,
  defaultPreferences,
  type Backdrop,
  type BootInfo,
  type CustomBackdrop,
  type Preferences,
  type PreferencesPatch,
} from '../../shared/desktop'
import {
  Avatar,
  Banner,
  Button,
  Capsule,
  IconButton,
  Segmented,
  Select,
  SettingsGroup,
  SettingsRow,
  Slider,
  Spinner,
  Toggle,
} from '../components/Controls'
import { ClientProblem, unwrap } from '../queries/client'
import styles from './Settings.module.css'
import { useTranslation } from '../i18n'
import { languageNames, languages } from '../../shared/locales'

export type SettingsCategory =
  | 'general'
  | 'look'
  | 'notify'
  | 'updates'
  | 'connection'
  | 'models'
  | 'platforms'
  | 'devices'
  | 'computer'
  | 'yukis'
  | 'advanced'

// `heading` null: the current Yuki's own group; '' : no heading. Labels are `settings:category.*`.
const groups: {
  heading: 'appGroup' | '' | null
  items: { id: SettingsCategory; icon: LucideIcon }[]
}[] = [
  {
    heading: 'appGroup',
    items: [
      { id: 'general', icon: SlidersHorizontal },
      { id: 'look', icon: Palette },
      { id: 'notify', icon: Bell },
      { id: 'updates', icon: Download },
    ],
  },
  {
    heading: null,
    items: [
      { id: 'connection', icon: Server },
      { id: 'models', icon: Cpu },
      { id: 'platforms', icon: MessagesSquare },
      { id: 'devices', icon: ShieldCheck },
      { id: 'computer', icon: Laptop },
    ],
  },
  {
    heading: '',
    items: [
      { id: 'yukis', icon: Snowflake },
      { id: 'advanced', icon: Wrench },
    ],
  },
]

export function Settings({
  boot,
  preferences,
  save,
  back,
  connection,
  connections,
  onSelect,
  onConnection,
  about,
  onLoggedOut,
  category,
  onCategory,
  modelPage,
  onModelPage,
  onAddCharacter,
  onDeployLocal,
  onQQLogin,
  onDeployRemote,
}: {
  boot: BootInfo
  preferences: Preferences
  save(patch: PreferencesPatch | ((current: Preferences) => PreferencesPatch)): Promise<void>
  back(): void
  connection?: Connection
  connections: Connection[]
  onSelect(connection: Connection): void
  onConnection(connection: Connection): void
  about(): void
  onLoggedOut(): Promise<void>
  category: SettingsCategory
  onCategory(category: SettingsCategory): void
  modelPage: ModelPage
  onModelPage(page: ModelPage): void
  onAddCharacter(): void
  onDeployLocal(): void
  onQQLogin(): void
  onDeployRemote(): void
}) {
  const { t } = useTranslation(['settings', 'common', 'remoteDeploy'])
  const keepInTray = t(
    boot.platform === 'darwin' ? 'settings:keepInMenuBar' : 'settings:keepInTray',
  )
  const modEnter = boot.platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter'
  const shown = connection?.logout ? 'connection' : category
  const appearance = shown === 'look'
  useWindowTransparency(appearance ? undefined : preferences.transparency)
  const visibleGroups = groups.filter(
    (group) => group.heading !== null || (connection && !connection.needsPairing),
  )
  const [error, setError] = useState<{ section: string; message: string }>()
  const [edge, scrolled] = useScrolledUnder<HTMLElement>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const query = useQueryClient()
  const login = useQuery({
    queryKey: ['desktop', 'login-item'],
    queryFn: () => window.yuki.loginItem().then(unwrap),
    retry: false,
  })
  const history = useQuery({
    queryKey: [connection?.characterId, 'retired-history'],
    queryFn: () => window.yuki.client.retiredHistory(connection!.characterId).then(unwrap),
    enabled: shown === 'advanced' && !!connection,
  })
  const choose = (value: SettingsCategory) => {
    onCategory(value)
    setError(undefined)
    setNotice('')
  }
  const change = async (patch: Parameters<typeof save>[0], section: string) => {
    setError(undefined)
    try {
      await save(patch)
    } catch {
      setError({ section, message: t('settings:saveFailed') })
    }
  }
  // A picture of one's own: chosen in the file dialog, or dropped. A blur its place has (the dark
  // picture of one already blurred) is drawn for it at once, so it is never shown sharp under it.
  const pictureFor = async (picture?: File, blur = 0) => {
    setError(undefined)
    try {
      const input = picture
        ? unwrap(await window.yuki.backgrounds.drop(picture))
        : unwrap(await window.yuki.backgrounds.pick())
      if (!input) return undefined
      const id = await importBackdrop(input.bytes).catch((error: unknown) => {
        throw error instanceof ClientProblem ? error : new ClientProblem('unsupported_image')
      })
      if (blur) await blurBackdrop(id, blur)
      return id
    } catch (error) {
      setError({
        section: 'look',
        message: error instanceof Error ? error.message : t('settings:saveFailed'),
      })
      return undefined
    }
  }
  // One's own pictures, kept side by side: one added is kept beside the rest and shown; one
  // removed that was shown gives way to the default backdrop.
  // Each change is made to the pictures as they are when it is made, not as they were shown when it
  // began (a picture is read, or a blur drawn, in between).
  const chosen = chosenBackdrop(preferences)
  const addPicture = (picture?: File) =>
    void pictureFor(picture).then((id) => {
      if (id) return change((current) => keepBackdrop(current, id), 'look')
    })
  const removePicture = (id: string) =>
    void change(
      (current) => ({
        customBackdrops: current.customBackdrops.filter((picture) => picture.light !== id),
        ...(chosenBackdrop(current)?.light === id ? { backdrop: defaultPreferences.backdrop } : {}),
      }),
      'look',
    )
  const setLogin = async (enabled: boolean) => {
    setBusy(true)
    setError(undefined)
    try {
      query.setQueryData(['desktop', 'login-item'], unwrap(await window.yuki.loginItem(enabled)))
    } catch {
      setError({ section: 'startup', message: t('settings:loginFailed') })
    } finally {
      setBusy(false)
    }
  }
  const loginDescription =
    login.data?.reason === 'install-required'
      ? t('settings:loginInstallRequired')
      : login.data?.reason === 'system-approval-required'
        ? t('settings:loginApprovalRequired')
        : t('settings:loginDescription')
  const yukiTitle = connection && (
    <div className={styles.yukiTitle}>
      <Avatar name={connection.name} size={20} />
      <span className={styles.yukiName}>{connection.name}</span>
    </div>
  )
  const feedback = (section: string) => (
    <>
      {error?.section === section && <Banner status="failed">{error.message}</Banner>}
      {section === 'advanced' && notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
    </>
  )
  return (
    <section ref={edge} className={styles.settings} aria-label={t('settings:title')}>
      <EdgeFade shown={scrolled} />
      <header className={`${styles.header} ${scrolled ? styles.headerScrolled : ''}`}>
        <Capsule>
          <IconButton label={t('settings:back')} onClick={back} disabled={!!connection?.logout}>
            <ChevronLeft size={16} />
          </IconButton>
        </Capsule>
        <strong>{t('settings:title')}</strong>
        <ApplicationMenu platform={boot.platform} className={styles.menu} />
      </header>
      <div className={styles.layout}>
        <Sidebar label={t('settings:categories')} className={styles.categories}>
          {visibleGroups.map((group) => {
            const items = group.items.map((item) => (
              <SidebarItem
                key={item.id}
                selected={shown === item.id}
                icon={<item.icon size={16} />}
                onClick={() => choose(item.id)}
              >
                {t(`settings:category.${item.id}`)}
              </SidebarItem>
            ))
            return group.heading === null && connection ? (
              <SidebarGroup
                key="current-yuki"
                label={
                  <div className={styles.yukiHeader}>
                    {connections.length > 1 ? (
                      <RoleSwitcher
                        trigger={yukiTitle}
                        connections={connections}
                        selected={connection.characterId}
                        select={onSelect}
                        onAdd={onAddCharacter}
                        onDeploy={onDeployLocal}
                        onAbout={about}
                      />
                    ) : (
                      yukiTitle
                    )}
                  </div>
                }
              >
                {items}
              </SidebarGroup>
            ) : group.heading ? (
              <SidebarGroup key={group.heading} label={t(`settings:${group.heading}`)}>
                {items}
              </SidebarGroup>
            ) : (
              <div key="unnamed" className={styles.categoryGroup}>
                {items}
              </div>
            )
          })}
        </Sidebar>
        <div id="settings-panel" className={styles.pane} data-frost-children>
          <h2>
            {shown === 'connection' && connection
              ? t('settings:connectionOf', { name: connection.name })
              : t(`settings:category.${shown}`)}
          </h2>
          {shown === 'general' ? (
            <>
              <SettingsGroup data-frost-children heading={t('settings:language')}>
                {feedback('language')}
                <SettingsRow label={t('settings:interfaceLanguage')}>
                  <Select
                    aria-label={t('settings:interfaceLanguage')}
                    value={preferences.language}
                    onChange={(event) =>
                      void change(
                        { language: event.target.value as Preferences['language'] },
                        'language',
                      )
                    }
                  >
                    <option value="system">{t('common:followSystem')}</option>
                    {languages.map((language) => (
                      <option key={language} value={language} lang={language}>
                        {languageNames[language]}
                      </option>
                    ))}
                  </Select>
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup data-frost-children heading={t('settings:startup')}>
                {feedback('startup')}
                <SettingsRow label={t('settings:openAtLogin')} description={loginDescription}>
                  {login.isPending ? (
                    <Spinner />
                  ) : (
                    <>
                      {login.data?.reason === 'system-approval-required' && (
                        <Button
                          onClick={() => void login.refetch()}
                          aria-label={t('settings:reloadLogin')}
                        >
                          {t('settings:reload')}
                        </Button>
                      )}
                      <Toggle
                        label={t('settings:openAtLogin')}
                        checked={login.data?.enabled ?? false}
                        disabled={!login.data?.available || busy}
                        onChange={(enabled) => void setLogin(enabled)}
                      />
                    </>
                  )}
                </SettingsRow>
                {login.isError && (
                  <SettingsRow label={t('settings:loginUnreadable')}>
                    <Button onClick={() => void login.refetch()}>{t('settings:reload')}</Button>
                  </SettingsRow>
                )}
                <SettingsRow
                  label={keepInTray}
                  description={
                    boot.platform === 'linux'
                      ? t('settings:trayLinux')
                      : t('settings:trayDescription')
                  }
                >
                  <Toggle
                    label={keepInTray}
                    checked={preferences.keepInTray}
                    onChange={(keepInTray) => void change({ keepInTray }, 'startup')}
                  />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup data-frost-children heading={t('settings:input')}>
                {feedback('input')}
                <SettingsRow label={t('settings:sendMessage')}>
                  <Segmented
                    label={t('settings:sendMessage')}
                    kind="radio"
                    value={preferences.sendKey}
                    items={[
                      { value: 'enter', label: 'Enter' },
                      { value: 'command-enter', label: modEnter },
                    ]}
                    onChange={(sendKey) => void change({ sendKey }, 'input')}
                  />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup data-frost-children heading={t('settings:time')}>
                {feedback('time')}
                <SettingsRow
                  label={t('settings:timeDisplay')}
                  description={t('settings:timeDescription')}
                >
                  <Select
                    aria-label={t('settings:timeDisplay')}
                    value={preferences.timeZone}
                    onChange={(event) =>
                      void change(
                        { timeZone: event.target.value as Preferences['timeZone'] },
                        'time',
                      )
                    }
                  >
                    <option value="system">{t('common:followSystem')}</option>
                    <option value="Asia/Taipei">{t('settings:taipeiTime')}</option>
                  </Select>
                </SettingsRow>
              </SettingsGroup>
            </>
          ) : appearance ? (
            <SettingsGroup data-frost-children>
              {feedback('look')}
              <SettingsRow label={t('settings:theme')}>
                <Segmented
                  label={t('settings:theme')}
                  kind="radio"
                  value={preferences.theme}
                  items={[
                    { value: 'system', label: t('common:followSystem') },
                    { value: 'light', label: t('settings:light') },
                    { value: 'dark', label: t('settings:dark') },
                  ]}
                  onChange={(theme) => void change({ theme }, 'look')}
                />
              </SettingsRow>
              <SettingsRow
                label={t('settings:transparency')}
                description={t('settings:transparencyDescription')}
              >
                <TransparencySlider
                  value={preferences.transparency}
                  onChange={(transparency) => change({ transparency }, 'look')}
                />
              </SettingsRow>
              <SettingsRow
                label={t('settings:backdrop')}
                description={t('settings:backdropDescription')}
              >
                <BackdropPicker
                  value={preferences.backdrop}
                  custom={preferences.customBackdrops}
                  onChange={(backdrop) => void change({ backdrop }, 'look')}
                  onPicture={addPicture}
                  onRemove={removePicture}
                />
              </SettingsRow>
              {chosen && (
                <CustomBackdropRows
                  key={chosen.light}
                  backdrop={chosen}
                  add={() => addPicture()}
                  pictureFor={() => pictureFor(undefined, chosen.blur)}
                  change={(part) =>
                    change(
                      (current) => ({
                        customBackdrops: current.customBackdrops.map((picture) =>
                          picture.light === chosen.light ? { ...picture, ...part } : picture,
                        ),
                      }),
                      'look',
                    )
                  }
                  remove={() => removePicture(chosen.light)}
                />
              )}
              <SettingsRow
                label={t('settings:reducedMotion')}
                description={t('settings:reducedMotionDescription')}
              >
                <Toggle
                  label={t('settings:reducedMotion')}
                  checked={preferences.reducedMotion}
                  onChange={(reducedMotion) => void change({ reducedMotion }, 'look')}
                />
              </SettingsRow>
              <SettingsRow label={t('settings:highContrast')}>
                <Toggle
                  label={t('settings:highContrast')}
                  checked={preferences.highContrast}
                  onChange={(highContrast) => void change({ highContrast }, 'look')}
                />
              </SettingsRow>
            </SettingsGroup>
          ) : shown === 'notify' ? (
            <SettingsGroup data-frost-children description={t('settings:notifyScope')}>
              {feedback('notify')}
              {(['notifyProactive', 'notifyWaiting', 'notifyCompleted', 'notifyHelp'] as const).map(
                (key) => (
                  <SettingsRow key={key} label={t(`settings:${key}`)}>
                    <Toggle
                      label={t(`settings:${key}`)}
                      checked={preferences[key]}
                      onChange={(value) => void change({ [key]: value }, 'notify')}
                    />
                  </SettingsRow>
                ),
              )}
            </SettingsGroup>
          ) : shown === 'updates' ? (
            <SettingsGroup data-frost-children heading={t('settings:appUpdates')}>
              <UpdatePanel preferences={preferences} save={save} />
            </SettingsGroup>
          ) : shown === 'models' ? (
            connection && (
              <ModelSettings
                key={connection.characterId}
                connection={connection}
                page={modelPage}
                onPage={onModelPage}
              />
            )
          ) : shown === 'platforms' ? (
            connection && (
              <Platforms
                key={connection.characterId}
                connection={connection}
                onQQLogin={onQQLogin}
              />
            )
          ) : shown === 'computer' ? (
            // One key for the page: siblings sharing a key leave one behind on the next page.
            <Fragment key={connection?.characterId}>
              <AgentConnector
                connection={connection}
                deviceLabel={boot.deviceLabel}
                onUpdates={() => onCategory('updates')}
              />
              {connection && <AgentShares connection={connection} />}
              {connection && <ComputerAccess connection={connection} />}
            </Fragment>
          ) : shown === 'devices' ? (
            connection && <DeviceSecurity key={connection.characterId} connection={connection} />
          ) : shown === 'connection' ? (
            connection &&
            (connection.logout ? (
              <SettingsGroup data-frost-children heading={t('settings:logout')}>
                <LogoutFlow
                  key={connection.characterId}
                  connection={connection}
                  onConnection={onConnection}
                  onLoggedOut={onLoggedOut}
                />
              </SettingsGroup>
            ) : (
              <ServerSettings
                key={connection.characterId}
                connection={connection}
                onConnection={onConnection}
                onLoggedOut={onLoggedOut}
                about={about}
              />
            ))
          ) : shown === 'yukis' ? (
            <>
              {connections.length > 0 && (
                <SettingsGroup data-frost-children heading={t('settings:connected')}>
                  {connections.map((item) => {
                    const current = item.characterId === connection?.characterId
                    const status = item.needsPairing
                      ? t('settings:needsPairing')
                      : item.logout
                        ? t('settings:logoutPending')
                        : current
                          ? t('settings:current')
                          : ''
                    return (
                      <SettingsRow
                        key={item.characterId}
                        label={item.name}
                        description={`${item.baseUrl}${status ? ` · ${status}` : ''}`}
                      >
                        <Avatar name={item.name} size={24} />
                        {!current && (
                          <Button onClick={() => onSelect(item)}>{t('settings:switch')}</Button>
                        )}
                      </SettingsRow>
                    )
                  })}
                </SettingsGroup>
              )}
              <SettingsGroup data-frost-children heading={t('settings:add')}>
                <SettingsRow
                  label={t('settings:connectExisting')}
                  description={t('settings:connectExistingDescription')}
                >
                  <Button onClick={onAddCharacter}>{t('settings:connect')}</Button>
                </SettingsRow>
                <SettingsRow
                  label={t('settings:deployLocal')}
                  description={t('settings:deployLocalDescription')}
                >
                  <Button onClick={onDeployLocal}>{t('settings:deployManage')}</Button>
                </SettingsRow>
                <SettingsRow
                  label={t('remoteDeploy:deploy')}
                  description={t('remoteDeploy:deployDescription')}
                >
                  <Button onClick={onDeployRemote}>{t('remoteDeploy:deploy')}</Button>
                </SettingsRow>
              </SettingsGroup>
            </>
          ) : (
            <SettingsGroup data-frost-children>
              {feedback('advanced')}
              <SettingsRow
                label={t('settings:exportDiagnostics')}
                description={t('settings:exportDiagnosticsDescription')}
              >
                <Button
                  loading={busy}
                  onClick={async () => {
                    setBusy(true)
                    setError(undefined)
                    setNotice('')
                    try {
                      if (unwrap(await window.yuki.exportDiagnostics()))
                        setNotice(t('settings:diagnosticsExported'))
                    } catch {
                      setError({
                        section: 'advanced',
                        message: t('settings:diagnosticsFailed'),
                      })
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  {t('settings:export')}
                </Button>
              </SettingsRow>
              {!!history.data?.length && (
                <SettingsRow
                  label={t('settings:retiredHistory')}
                  description={t('settings:retiredHistoryDescription')}
                >
                  <Button
                    onClick={async () => {
                      setError(undefined)
                      try {
                        if (
                          unwrap(
                            await window.yuki.client.exportRetiredHistory(connection!.characterId),
                          )
                        )
                          setNotice(t('settings:retiredExported'))
                      } catch {
                        setError({ section: 'advanced', message: t('settings:retiredFailed') })
                      }
                    }}
                  >
                    {t('settings:exportRecords', {
                      count: history.data.reduce((sum, item) => sum + item.count, 0),
                    })}
                  </Button>
                </SettingsRow>
              )}
            </SettingsGroup>
          )}
        </div>
      </div>
    </section>
  )
}

const previewTransparency = (value: number) =>
  document.documentElement.style.setProperty('--window-transparency', String(value / 100))

// Only the visible owner applies the window value. The slider keeps its preview until it leaves.
export function useWindowTransparency(value: number | undefined) {
  useLayoutEffect(() => {
    if (value !== undefined) previewTransparency(value)
  }, [value])
}

/*
 * The window's transparency (docs/reports/2026-11-23-liquid-glass/slider-v2.md): the page follows
 * the thumb at once through `--window-transparency`, and the preference is saved when it is let
 * go, or at once when it reaches or leaves 0, which turns the window's native material off or on.
 */
function TransparencySlider({
  value,
  onChange,
}: {
  value: number
  onChange(value: number): Promise<void>
}) {
  const { t } = useTranslation(['settings'])
  // Echo each choice to the thumb immediately. Only its own save can clear it, even
  // when a later key chose the same number. On failure the saved value takes over.
  const [pending, setPending] = useState<{ value: number }>()
  const shown = pending?.value ?? value
  const crossed = useRef<number | undefined>(undefined)
  const commit = async (next: number) => {
    const choice = { value: next }
    setPending(choice)
    await onChange(next)
    setPending((current) => (current === choice ? undefined : current))
  }
  useWindowTransparency(shown)
  return (
    <div className={styles.transparency}>
      <svg role="img" aria-label={t('settings:transparencyMin')} viewBox="0 0 16 16">
        <rect x="3" y="3" width="10" height="10" rx="2.5" fill="currentColor" />
      </svg>
      <Slider
        label={t('settings:transparency')}
        value={shown}
        min={0}
        max={100}
        valueText={(value) =>
          value === 0
            ? t('settings:transparencyOpaque')
            : t('settings:transparencyValue', { value })
        }
        onChange={(next) => {
          previewTransparency(next)
          if ((next === 0) !== (shown === 0)) {
            crossed.current = next
            void commit(next)
          }
        }}
        onCommit={(next) => {
          const saved = crossed.current === next
          crossed.current = undefined
          if (!saved) void commit(next)
        }}
      />
      <svg role="img" aria-label={t('settings:transparencyMax')} viewBox="0 0 16 16">
        <rect
          x="1.6"
          y="1.6"
          width="12.8"
          height="12.8"
          rx="3"
          fill="currentColor"
          fillOpacity="0.2"
          stroke="currentColor"
          strokeWidth="1.33"
        />
      </svg>
    </div>
  )
}

/*
 * The picture of one's own shown: another one added beside it, a separate one for dark, how it
 * fits, its blur and dim, or removed; each kept picture has these of its own. A blur is drawn into
 * a copy of each picture when it is let go, then saved.
 */
function CustomBackdropRows({
  backdrop,
  add,
  pictureFor,
  change,
  remove,
}: {
  backdrop: CustomBackdrop
  add(): void
  pictureFor(): Promise<string | undefined>
  change(part: Partial<CustomBackdrop>): Promise<void>
  remove(): void
}) {
  const { t } = useTranslation(['settings'])
  const [separate, setSeparate] = useState(Boolean(backdrop.dark))
  const chooseDark = () =>
    void pictureFor().then((dark) => {
      if (dark) return change({ dark })
    })
  return (
    <>
      <SettingsRow label={t('settings:backdrops.custom')}>
        <Button onClick={add}>{t('settings:backdropChoose')}</Button>
        {separate && <Button onClick={chooseDark}>{t('settings:backdropChooseDark')}</Button>}
        <Button onClick={remove}>{t('settings:backdropRemove')}</Button>
      </SettingsRow>
      <SettingsRow label={t('settings:backdropPerTheme')}>
        <Toggle
          label={t('settings:backdropPerTheme')}
          checked={separate}
          onChange={(next) => {
            setSeparate(next)
            if (!next && backdrop.dark) void change({ dark: undefined })
          }}
        />
      </SettingsRow>
      <SettingsRow label={t('settings:backdropFit')}>
        <Segmented
          label={t('settings:backdropFit')}
          kind="radio"
          value={backdrop.fit}
          items={[
            { value: 'fill', label: t('settings:backdropFill') },
            { value: 'fit', label: t('settings:backdropFitInside') },
            { value: 'tile', label: t('settings:backdropTile') },
          ]}
          onChange={(fit) => void change({ fit })}
        />
      </SettingsRow>
      <SettingsRow label={t('settings:backdropBlur')}>
        <div className={styles.backdropSlider}>
          <Slider
            label={t('settings:backdropBlur')}
            value={backdrop.blur}
            min={0}
            max={20}
            valueText={(value) => t('settings:backdropBlurValue', { value })}
            onChange={() => {}}
            onCommit={(blur) =>
              void Promise.all(
                [backdrop.light, backdrop.dark]
                  .filter((id): id is string => Boolean(id) && blur > 0)
                  .map((id) => blurBackdrop(id, blur)),
              ).then(() => change({ blur }))
            }
          />
        </div>
      </SettingsRow>
      <SettingsRow label={t('settings:backdropDim')}>
        <div className={styles.backdropSlider}>
          <Slider
            label={t('settings:backdropDim')}
            value={backdrop.dim}
            min={0}
            max={60}
            valueText={(value) => t('settings:backdropDimValue', { value })}
            onChange={() => {}}
            onCommit={(dim) => void change({ dim })}
          />
        </div>
      </SettingsRow>
    </>
  )
}

// Each choice previews the backdrop itself, in the current theme: the patterns, then each picture
// of one's own (removed from its corner), then a tile that adds another, which also takes a
// picture dropped on it.
function BackdropPicker({
  value,
  custom,
  onChange,
  onPicture,
  onRemove,
}: {
  value: Backdrop
  custom: CustomBackdrop[]
  onChange(value: Backdrop): void
  onPicture(picture?: File): void
  onRemove(id: string): void
}) {
  const { t } = useTranslation(['settings'])
  const [dropping, setDropping] = useState(false)
  const choices: Backdrop[] = [
    ...backdrops,
    ...custom.map((picture) => `custom:${picture.light}` as const),
  ]
  return (
    <div role="radiogroup" aria-label={t('settings:backdrop')} className={styles.backdrops}>
      {choices.map((backdrop, index) => {
        const kept = index - backdrops.length,
          picture = custom[kept]
        const radio = (
          <button
            key={backdrop}
            type="button"
            role="radio"
            aria-checked={value === backdrop}
            tabIndex={value === backdrop ? 0 : -1}
            className={styles.backdrop}
            onClick={() => onChange(backdrop)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
              event.preventDefault()
              onChange(
                choices[
                  (index + (event.key === 'ArrowRight' ? 1 : choices.length - 1)) % choices.length
                ]!,
              )
              const group = event.currentTarget.closest('[role="radiogroup"]')!
              requestAnimationFrame(() =>
                group.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(),
              )
            }}
          >
            <span
              className={styles.backdropSwatch}
              style={{
                background: picture
                  ? `url("${backdropUrl(`${picture.light}.webp`)}") center / cover`
                  : `var(--backdrop-${backdrop}), var(--surface-page)`,
              }}
            />
            <span>
              {picture
                ? t('settings:backdropKept', { index: kept + 1 })
                : t(`settings:backdrops.${backdrop as (typeof backdrops)[number]}`)}
            </span>
          </button>
        )
        return picture ? (
          <span key={backdrop} className={styles.kept}>
            {radio}
            <button
              type="button"
              className={styles.forget}
              aria-label={t('settings:backdropForget', { index: kept + 1 })}
              onClick={() => onRemove(picture.light)}
            >
              <X size={10} strokeWidth={3} aria-hidden="true" />
            </button>
          </span>
        ) : (
          radio
        )
      })}
      <button
        type="button"
        className={styles.backdrop}
        onClick={() => onPicture()}
        onDragOver={(event: DragEvent<HTMLButtonElement>) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDropping(true)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event: DragEvent<HTMLButtonElement>) => {
          event.preventDefault()
          setDropping(false)
          const picture = event.dataTransfer.files[0]
          if (picture) onPicture(picture)
        }}
      >
        <span
          className={`${styles.backdropSwatch} ${styles.add}`}
          data-dropping={dropping ? '' : undefined}
          title={dropping ? t('settings:backdropDrop') : undefined}
        >
          <Plus size={16} aria-hidden="true" />
        </span>
        <span>{t('settings:backdropAdd')}</span>
      </button>
    </div>
  )
}
