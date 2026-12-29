import type { SyncHint } from '../shared/sync'
import type { ComputerScreen } from '../shared/api'
import electronUpdater from 'electron-updater'
import { AppUpdates, verifyPublisher } from './updates'
import { FeedOnlyUpdater } from './feed-updater'
import { DesktopReleaseProvider } from './release-provider'
import { gte, valid } from 'semver'
import {
  app,
  autoUpdater,
  clipboard,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeTheme,
  nativeImage,
  Menu,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron'
import { heldComputers } from './computer-exit'
import { hostname, tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createWindow, setWindowMode, setKeyboardCapture, windowShown } from './windows'
import { applyWindowAppearance, platformMaterial } from './window-appearance'
import { installMenu } from './menu'
import { language, setLanguage, t } from './i18n'
import { displayLanguage, languagePreferences, listNames } from '../shared/locales'
import { LocalStore } from './store'
import { Backgrounds } from './backgrounds'
import {
  backdrops,
  chosenBackdrop,
  defaultPreferences,
  type BackdropTable,
  type BootInfo,
  type Preferences,
  type PreferencesPatch,
  type NavigationTarget,
} from '../shared/desktop'
import type {
  ApiRead,
  OutboxRange,
  ApiReply,
  CharacterCommand,
  AttachmentSource,
  ArtifactSource,
  WorkCommand,
  WorkDraftQuestion,
  NativeAnswer,
  AgentShareCommand,
  ComputerAccessCommand,
  ComputerCommand,
  Profile,
  SoulCommand,
  SoulEdit,
} from '../shared/api'
import type {
  ModelApplyInput,
  ModelTestInput,
  ModelDiscoverInput,
  ModelStatsQuery,
} from '../shared/models'
import { browserSignIn } from './chatgpt-login'
import { Connections } from './connections'
import { ApiError } from './api/client'
import { avatarInput } from './avatar-input'
import { NativeShell } from './native'
import { ClientNotifications } from './notifications'
import { LoginItem } from './login-item'
import { diagnostics } from './diagnostics'
import { AgentConnector } from './agent-connector'
import type {
  ConnectorHolder,
  ConnectorPairing,
  ConnectorPermission,
  ConnectorServiceAction,
  ConnectorConfiguration,
  ConnectorTarget,
  ConnectorOperation,
  ConnectorDriver,
  ConnectorTerminal,
  ConnectorTerminalControl,
} from '../shared/connector'
import type { components } from '../shared/contract.gen'
import { LocalBot } from './local-bot'
import { RemoteYuki } from './remote'
import { ServerUpdates } from './server-updates'
import { ManagedUpdates } from './managed-updates'
import type { RemoteDeployInput, SshAccess, TransportChange } from '../shared/ssh'
import type { ExistingSnowLumaControl, LocalBotConfiguration } from '../shared/local-bot'
import type { PluginSave, PluginScope } from '../shared/plugins'
import type { PlatformApplyInput } from '../shared/platforms'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])
if (process.env.YUKI_DESKTOP_DATA) app.setPath('userData', process.env.YUKI_DESKTOP_DATA)
app.setAppUserModelId('life.yuki.desktop')

let win: BrowserWindow | undefined
let pairLink: string | null = null
let reveal: (() => void) | undefined
let openTarget: NavigationTarget | null = null
const receiveLink = (link: string) => {
  if (!/^yuki:\/\/pair\?/i.test(link)) return
  pairLink = link
  openTarget = null
  if (win && !win.isDestroyed()) win.webContents.send('yuki:pair-link', link)
  reveal?.()
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  receiveLink(url)
})
const lock = app.requestSingleInstanceLock()
if (!lock) app.quit()
else {
  app.on('second-instance', (_event, argv) => {
    argv.filter((arg) => /^yuki:\/\//i.test(arg)).forEach(receiveLink)
    reveal?.()
  })
  process.argv.filter((arg) => /^yuki:\/\//i.test(arg)).forEach(receiveLink)
  void app.whenReady().then(() => {
    const store = new LocalStore(join(app.getPath('userData'), 'desktop.sqlite3'))
    const backgrounds = new Backgrounds(join(app.getPath('userData'), 'backgrounds'))
    nativeTheme.themeSource = store.preferences().theme
    const shownLanguage = (preferences: Preferences) =>
      displayLanguage(preferences.language, app.getPreferredSystemLanguages())
    setLanguage(shownLanguage(store.preferences()))
    app.setAsDefaultProtocolClient('yuki')
    const renderer = resolve(import.meta.dirname, '../renderer')
    protocol.handle('app', (request) => {
      const url = new URL(request.url)
      if (url.hostname === 'desktop' && url.pathname.startsWith('/__media/'))
        return connections.previews.response(request)
      if (url.hostname === 'desktop' && url.pathname.startsWith('/__backgrounds/')) {
        const file = backgrounds.file(decodeURIComponent(url.pathname.slice(15)))
        return file
          ? net.fetch(pathToFileURL(file).toString())
          : new Response(null, { status: 404 })
      }
      const path = resolve(renderer, `.${decodeURIComponent(url.pathname)}`)
      if (url.hostname !== 'desktop' || !path.startsWith(renderer + sep))
        return new Response(null, { status: 404 })
      return net.fetch(pathToFileURL(path).toString())
    })
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (!details.url.startsWith('app://desktop/')) {
        callback({ responseHeaders: details.responseHeaders })
        return
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-src 'self' blob:",
          ],
        },
      })
    })
    let microphoneRequested = false
    session.defaultSession.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        const audio =
          microphoneRequested &&
          contents === win?.webContents &&
          permission === 'media' &&
          'mediaTypes' in details &&
          details.mediaTypes?.every((type) => type === 'audio') === true
        if (audio) microphoneRequested = false
        callback(audio)
      },
    )
    const authorize = (event: Electron.IpcMainInvokeEvent) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame
      )
        throw new Error('untrusted_ipc')
    }
    const hint = (id: string, kind: string, data?: unknown) => {
      if (win) win.webContents.send('yuki:hint', id, kind, data, windowShown(win))
    }
    const connections = new Connections(
      store,
      app.getPath('userData'),
      app.getVersion(),
      (id, kind, data) => {
        hint(id, kind, data)
        if (kind === 'address') managed.addressChanged(id)
        if (kind === 'connection' && (data as { code?: string }).code === 'unauthenticated')
          void notifications.pause(id)
        if (kind === 'sync') void notifications.sync(id, data as SyncHint).catch(() => {})
        else if (kind === 'retry-reads') void notifications.wake(id).catch(() => {})
        else if (
          kind === 'conversation' &&
          (data as { conversation_id: string }).conversation_id ===
            connections.connection(id).conversationId
        )
          void notifications.wake(id, 'messages').catch(() => {})
        else if (kind === 'work' || kind === 'work-projection' || kind === 'computer')
          void notifications.wake(id, 'work').catch(() => {})
      },
    )
    const native = new NativeShell(
      () => win,
      () => reveal?.(),
      (target) => {
        openTarget = target
        win?.webContents.send('yuki:open-target', target)
      },
    )
    connections.onIdentity = (id, name) => native.characterName(id, name)
    const decorations = new Map<string, Promise<void>>()
    connections.onProfile = (id, profile) => {
      const key = native.prepareCharacter(id, profile),
        pendingKey = `${id}/${key}`
      if (!profile.avatar || native.hasDecoration(id, key) || decorations.has(pendingKey)) return
      const work = connections
        .avatarBytes(id, profile.avatar.sha256, 128)
        .then((bytes) => native.decorate(id, key, bytes))
        .catch(() => {})
        .finally(() => decorations.delete(pendingKey))
      decorations.set(pendingKey, work)
    }
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['ws://*/*', 'wss://*/*'] },
      (details, callback) => {
        const development =
          !app.isPackaged &&
          process.env.ELECTRON_RENDERER_URL &&
          details.url.startsWith(process.env.ELECTRON_RENDERER_URL.replace(/^http/, 'ws') + '/')
        callback({
          cancel:
            !development &&
            !(
              details.webContentsId === win?.webContents.id &&
              connections.computerTickets.consume(details.url)
            ),
        })
      },
    )
    const notifications = new ClientNotifications(store, connections, (notice) =>
      native.show(notice),
    )
    native.update(store.preferences())
    let quitAllowed = false,
      askingToQuit = false
    let installAfterQuit: ((accepted: boolean) => void) | undefined
    let closingResources = false
    let suspendedForUpdate: string[] = []
    const updates = new AppUpdates(
      {
        version: app.getVersion(),
        packaged: app.isPackaged,
        platform: process.platform,
        appImage: process.env.APPIMAGE,
        channel: store.preferences().updateChannel,
      },
      () => {
        const sdk =
          process.platform === 'linux' && !process.env.APPIMAGE
            ? new FeedOnlyUpdater()
            : electronUpdater.autoUpdater
        if (sdk instanceof electronUpdater.NsisUpdater)
          sdk.verifyUpdateCodeSignature = verifyPublisher
        sdk.setFeedURL({ provider: 'custom', updateProvider: DesktopReleaseProvider })
        return sdk
      },
      (state) => {
        if (win && !win.webContents.isDestroyed()) win.webContents.send('yuki:update', state)
        if (state.phase === 'error' && installAfterQuit && !closingResources) {
          installAfterQuit(false)
          installAfterQuit = undefined
          quitAllowed = false
          connections.resumeAfterUpdate(suspendedForUpdate)
          suspendedForUpdate = []
          reveal?.()
        }
      },
      process.platform === 'darwin' ? autoUpdater : undefined,
    )
    let leaveReady: number | undefined
    let leaving:
      { id: string; promise: Promise<boolean>; resolve(allowed: boolean): void } | undefined
    const askToLeave = () => {
      if (!win || win.webContents.isCrashed() || win.webContents.id !== leaveReady)
        return Promise.resolve(true)
      if (leaving) return leaving.promise
      const id = randomUUID()
      let resolve!: (allowed: boolean) => void
      const promise = new Promise<boolean>((done) => {
        resolve = done
      }).finally(() => {
        leaving = undefined
      })
      leaving = { id, promise, resolve }
      win.webContents.send('yuki:leave-request', id)
      return promise
    }
    ipcMain.handle('yuki:window-shown', (event) => {
      authorize(event)
      return windowShown(win!)
    })
    ipcMain.handle('yuki:leave-ready', (event) => {
      authorize(event)
      leaveReady = event.sender.id
    })
    ipcMain.handle('yuki:leave-response', (event, id: string, allowed: boolean) => {
      authorize(event)
      if (leaving?.id === id && typeof allowed === 'boolean') leaving.resolve(allowed)
    })
    powerMonitor.on('shutdown', () => {
      quitAllowed = true
    })
    app.on('before-quit', (event) => {
      if (quitAllowed) return
      event.preventDefault()
      if (askingToQuit) return
      askingToQuit = true
      void (async () => {
        if (!(await askToLeave())) return false
        const held = await heldComputers(connections)
        if (!held.length) return true
        reveal?.()
        const offline = held.some((item) => item.offline)
        const options = {
          type: 'question' as const,
          title: t('dialogs:quitControlTitle'),
          message: t(offline ? 'dialogs:quitControlMessageOffline' : 'dialogs:quitControlMessage', {
            names: listNames(
              language(),
              held.map((item) => item.connection.name),
            ),
          }),
          detail: t(offline ? 'dialogs:quitControlDetailOffline' : 'dialogs:quitControlDetail'),
          buttons: [t('dialogs:returnAndQuit'), t('dialogs:keepAndQuit'), t('dialogs:cancel')],
          defaultId: 0,
          cancelId: 2,
        }
        const choice = win
          ? await dialog.showMessageBox(win, options)
          : await dialog.showMessageBox(options)
        if (choice.response === 2) return false
        if (choice.response === 1) return true
        for (const item of held) {
          const result = await connections.computerCommand(item.connection.characterId, {
            action: 'return',
            leaseId: item.leaseId,
            // The receipt note is data kept by the server, not interface text.
            note: '使用者交回控制並結束 App。',
          })
          if (result.state !== 'result' || result.problem) {
            const failure = {
              type: 'warning' as const,
              message: t('dialogs:returnUnconfirmed'),
              detail: t('dialogs:returnUnconfirmedDetail'),
            }
            if (win) await dialog.showMessageBox(win, failure)
            else await dialog.showMessageBox(failure)
            return false
          }
        }
        return true
      })()
        .then(async (allowed) => {
          if (!allowed) {
            installAfterQuit?.(false)
            installAfterQuit = undefined
            return
          }
          if (installAfterQuit) {
            updates.prepareInstall()
            // Resolve the invoking activity before waiting for all activities to settle.
            installAfterQuit(true)
            const suspension = connections.suspendForUpdate()
            suspendedForUpdate = suspension.ids
            await suspension.settled
            quitAllowed = true
            updates.installNow()
          } else {
            quitAllowed = true
            app.quit()
          }
        })
        .catch(() => {
          updates.installFailed()
          installAfterQuit?.(false)
          installAfterQuit = undefined
          quitAllowed = false
          connections.resumeAfterUpdate(suspendedForUpdate)
          suspendedForUpdate = []
        })
        .finally(() => {
          askingToQuit = false
        })
    })
    const action = <A extends unknown[], T>(name: string, run: (...args: A) => T | Promise<T>) => {
      ipcMain.handle(`yuki:${name}`, async (event, ...args: A): Promise<ApiReply<T>> => {
        authorize(event)
        try {
          return { ok: true, value: await run(...args) }
        } catch (error) {
          return {
            ok: false,
            code: error instanceof ApiError ? error.code : 'unknown',
            ...(error instanceof ApiError && error.reason ? { reason: error.reason } : {}),
            ...(error instanceof ApiError && error.details ? { details: error.details } : {}),
          }
        }
      })
    }
    action('update-state', () => updates.state())
    const resourceRoot = app.isPackaged
      ? process.resourcesPath
      : join(app.getAppPath(), 'resources')
    // The Connector child is attributed to Yuki.app, so Yuki.app asks on its behalf.
    const requestPermission: Record<ConnectorPermission, () => Promise<void>> = {
      screen: () =>
        desktopCapturer
          .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
          .then(
            () => undefined,
            (error: unknown) => console.error('Screen recording request failed', error),
          ),
      input: async () => {
        systemPreferences.isTrustedAccessibilityClient(true)
      },
    }
    const askedPermissions = new Set<ConnectorPermission>()
    const connector = new AgentConnector({
      root: join(app.getPath('userData'), 'agent-connector'),
      bundledRuntime: app.isPackaged
        ? join(resourceRoot, 'agent-connector')
        : join(app.getAppPath(), '.cache', 'connector-runtime'),
      store,
      authorize: (id) => connections.authorizeConnector(id),
      admission: (id, device) => connections.connectorAdmission(id, device),
      verifyServer: (id, server, device) => connections.verifyConnectorServer(id, server, device),
      connected: () => pollUpdates('connector'),
      changed: () => {
        for (const connection of connections.list()) hint(connection.characterId, 'connector')
        const current = connector.current()
        native.connectorOperation(current, (holder) => connector.control(holder))
        // macOS lists an app under a privacy pane only after it asks; ask once per launch.
        for (const permission of ['screen', 'input'] as const)
          if (
            process.platform === 'darwin' &&
            current?.permissions?.[permission] === false &&
            !askedPermissions.has(permission)
          ) {
            askedPermissions.add(permission)
            void requestPermission[permission]()
          }
      },
    })
    void connector.restore().catch((error: unknown) => {
      console.error(
        'Connector startup failed',
        error instanceof ApiError ? error.code : 'connector_failed',
        error instanceof ApiError ? error.reason : undefined,
      )
    })
    action('connector-state', (id?: string) => connector.state(id))
    action('connector-install', (separate?: boolean) => connector.install(separate))
    action('connector-adopt', () => connector.adopt())
    action('connector-use-installation', (input: { executable: string; dataDirectory: string }) =>
      connector.useInstallation(input),
    )
    action('connector-connect', (input: { characterId: string; label: string }) =>
      connector.connect(input),
    )
    action('connector-pair', (input: ConnectorPairing) => connector.pair(input))
    action('connector-server', (input: { characterId: string; server: string }) =>
      connector.server(input),
    )
    action('connector-service', (command: ConnectorServiceAction) => connector.service(command))
    action('connector-control', (holder: ConnectorHolder, id?: string) => {
      connector.control(holder)
      return connector.state(id)
    })
    const privacyPanes: Record<ConnectorPermission, string> = {
      screen: 'Privacy_ScreenCapture',
      input: 'Privacy_Accessibility',
    }
    action('connector-permission-settings', async (permission: ConnectorPermission) => {
      if (!Object.hasOwn(privacyPanes, permission)) throw new ApiError('validation_error')
      await requestPermission[permission]()
      return shell.openExternal(
        `x-apple.systempreferences:com.apple.preference.security?${privacyPanes[permission]}`,
      )
    })
    action('connector-full-access', async (enabled: boolean, id?: string) => {
      const state = await connector.fullAccess(enabled)
      if (id && state.available && state.deviceId) {
        try {
          await connections.agentRead(id, `devices/${encodeURIComponent(state.deviceId)}`)
        } catch (error) {
          return { ...state, catalogProblem: error instanceof ApiError ? error.code : 'unknown' }
        }
      }
      return state
    })
    action('connector-discover', (driver?: ConnectorDriver) => connector.discover(driver))
    const refreshConnectorCatalog = async (
      id: string | undefined,
      deviceId: string | undefined,
      runtimeVersion?: string,
    ) => {
      if (runtimeVersion && (valid(runtimeVersion) === null || !gte(runtimeVersion, '0.4.3')))
        return { catalogProblem: 'connector_reload_required' }
      if (!id || !deviceId) return { catalogProblem: 'connector_catalog_unconfirmed' }
      try {
        await connections.agentRead(id, `devices/${encodeURIComponent(deviceId)}`)
      } catch (error) {
        return { catalogProblem: error instanceof ApiError ? error.code : 'unknown' }
      }
      return runtimeVersion ? {} : { catalogProblem: 'connector_catalog_unconfirmed' }
    }
    action('connector-configure', async (input: ConnectorConfiguration, id?: string) => {
      const saved = await connector.configure(input)
      return {
        instanceId: saved.instanceId,
        ...(await refreshConnectorCatalog(id, saved.deviceId, saved.runtimeVersion)),
      }
    })
    action('connector-remove', async (instance: string, id?: string) => {
      const removed = await connector.remove(instance)
      return {
        instanceId: removed.instanceId,
        ...(await refreshConnectorCatalog(id, removed.deviceId, removed.runtimeVersion)),
      }
    })
    action('connector-diagnose', (id: string) => connector.diagnose(id))
    action('connector-export-diagnostics', async () => {
      const summary = await connector.diagnostics()
      const result = await dialog.showSaveDialog(win!, {
        title: t('dialogs:exportConnectorDiagnostics'),
        defaultPath: `Yuki-connector-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
        filters: [{ name: t('dialogs:diagnostics'), extensions: ['json'] }],
      })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, JSON.stringify(summary, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
      })
      return true
    })
    action('connector-reveal-native', async (id: string) =>
      shell.showItemInFolder(await connector.nativeExecutable(id)),
    )
    const choosePath = async (directory: boolean) => {
      const options: Electron.OpenDialogOptions = {
        // Keep a chosen symlink (Homebrew's /opt/homebrew/bin/agy), not its versioned target,
        // which `brew upgrade` deletes.
        properties: directory ? ['openDirectory'] : ['openFile', 'noResolveAliases'],
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    }
    action('connector-choose-project', () => choosePath(true))
    action('connector-choose-executable', () => choosePath(false))
    action('connector-devices', async (id: string) => {
      const directory = await connections.agentRead<components['schemas']['NativeDirectory']>(
        id,
        'devices',
      )
      return directory.devices
    })
    action('connector-sessions', async (id: string, instance: string, cursor?: string) => {
      const page = await connections.agentRead<components['schemas']['NativeSessions']>(
        id,
        `instances/${encodeURIComponent(instance)}/sessions${cursor ? '?' + new URLSearchParams({ cursor }) : ''}`,
      )
      if (page.error) throw new ApiError(page.error)
      return { sessions: page.sessions ?? [], next_cursor: page.next_cursor }
    })
    const operationView = (item: components['schemas']['NativeOperation']): ConnectorOperation => ({
      id: item.operation_id,
      instance_id: item.instance_id,
      work_id: item.work_id ?? undefined,
      session_id: item.session_id ?? undefined,
      execution_id: item.execution_id ?? undefined,
      status: item.status ?? 'unknown',
      action: item.action ?? undefined,
      events: item.events ?? [],
      admitted: item.admitted ?? undefined,
      pending: item.pending ?? undefined,
      uncertain: item.uncertain ?? undefined,
      next_cursor: item.next_cursor ?? undefined,
      result: item,
    })
    action(
      'connector-operations',
      async (id: string, work?: string, cursor?: string, device?: string) => {
        const params = new URLSearchParams({
          ...(work ? { work_id: work } : {}),
          ...(cursor ? { cursor } : {}),
          ...(device ? { device_id: device } : {}),
        })
        const page = await connections.agentRead<components['schemas']['NativeOperations']>(
          id,
          `operations${params.size ? '?' + params : ''}`,
        )
        return { operations: page.items.map(operationView), next_cursor: page.next_cursor }
      },
    )
    action('connector-operation', async (id: string, operation: string, cursor?: number) =>
      operationView(
        await connections.agentRead<components['schemas']['NativeOperation']>(
          id,
          `operations/${encodeURIComponent(operation)}${cursor === undefined ? '' : '?' + new URLSearchParams({ cursor: String(cursor) })}`,
        ),
      ),
    )
    action('connector-terminals', async (id: string, device: string, cursor?: string) => {
      const params = new URLSearchParams({ device_id: device, ...(cursor ? { cursor } : {}) })
      const page = await connections.agentRead<{
        items: ConnectorTerminal[]
        next_cursor?: string | null
      }>(id, `terminals?${params}`)
      return { terminals: page.items, next_cursor: page.next_cursor }
    })
    action('connector-terminal', (id: string, run: string, cursor?: number) =>
      connections.agentRead<ConnectorTerminal>(
        id,
        `terminals/${encodeURIComponent(run)}${cursor === undefined ? '' : '?' + new URLSearchParams({ cursor: String(cursor) })}`,
      ),
    )
    action(
      'connector-terminal-control',
      (id: string, run: string, request: string, action: 'cancel') =>
        connections.agentRequest<ConnectorTerminalControl>(
          id,
          `terminals/${encodeURIComponent(run)}/control`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ request_id: request, action }),
          },
        ),
    )
    action('connector-terminal-control-read', (id: string, run: string, request: string) =>
      connections.agentRead<ConnectorTerminalControl>(
        id,
        `terminals/${encodeURIComponent(run)}/controls/${encodeURIComponent(request)}`,
      ),
    )
    action(
      'connector-submit',
      async (id: string, input: { text: string; agentTarget: ConnectorTarget }) => {
        const result = await connections.send(id, input.text, [], input.agentTarget)
        return {
          requestId: result.requestId,
          state: result.state,
          eventId: result.eventId,
          problem: result.problem,
        }
      },
    )
    const localBot = new LocalBot({
      resources: join(resourceRoot, 'local-bot'),
      store,
      connections,
      progress: (message) => win?.webContents.send('yuki:local-bot-progress', message),
    })
    action('local-bot-state', () => localBot.state())
    action('local-bot-presets', () => localBot.presets())
    action('local-bot-directory', () => choosePath(true))
    action('local-bot-deploy', (input: LocalBotConfiguration) => localBot.deploy(input))
    action('local-bot-start', () => localBot.start())
    action('local-bot-stop', () => localBot.stop())
    action('local-bot-connect', () => localBot.connect())
    action('local-bot-snowluma', (image: string) => localBot.enableSnowLuma(image))
    action('local-bot-existing-snowluma', (id: string, control?: ExistingSnowLumaControl) =>
      localBot.existingSnowLuma(id, control),
    )
    action('local-bot-snowluma-start', () => localBot.startSnowLuma())
    action('local-bot-snowluma-stop', () => localBot.stopSnowLuma())
    action('local-bot-snowluma-restart', () => localBot.restartSnowLuma())
    action('local-bot-snowluma-disable', () => localBot.disableSnowLuma())
    const remote = new RemoteYuki({
      resources: join(resourceRoot, 'local-bot'),
      connections,
      connector,
      progress: (step) => win?.webContents.send('yuki:remote-deploy-progress', step),
    })
    action('ssh-probe', (host: string, port: number) => remote.probe(host, port))
    action('ssh-forget-host', (host: string, port: number) => remote.forgetHost(host, port))
    action('ssh-choose-key', () => choosePath(false))
    action('ssh-pair', (input: { access: SshAccess; directory: string; label: string }) =>
      remote.pair(input),
    )
    const serverUpdates = new ServerUpdates({
      connections,
      connector,
      local: localBot,
      remote,
      resources: join(resourceRoot, 'local-bot'),
    })
    action('ssh-logs', (id: string) => remote.logs(id))
    action('ssh-snowluma', (id: string, image: string) => remote.snowLuma(id, image))
    action('ssh-snowluma-action', (id: string, kind: import('../shared/snowluma').SnowLumaAction) =>
      remote.snowLumaAction(id, kind),
    )
    action('remote-deploy-state', () => remote.state())
    action('remote-deploy-check', (access: SshAccess) => remote.check(access))
    action('remote-deploy-install-docker', (access: SshAccess, mirror: boolean) =>
      remote.installDocker(access, mirror),
    )
    action('remote-deploy-prepare', (access: SshAccess) => remote.prepare(access))
    action('remote-deploy', (input: RemoteDeployInput) => remote.deploy(input))
    action('update-check', () => updates.check())
    action('update-download', () => updates.download())
    action('update-cancel', () => updates.cancel())
    const installDesktop = async () => {
      if (!updates.canInstall()) throw new ApiError('update_not_downloaded')
      if (askingToQuit || installAfterQuit) return false
      return new Promise<boolean>((resolve) => {
        installAfterQuit = resolve
        app.quit()
      })
    }
    action('update-install', installDesktop)
    const clientAction = <A extends unknown[], T>(
      name: string,
      run: (id: string, ...args: A) => T | Promise<T>,
    ) => action(name, (id: string, ...args: A) => connections.activity(id, () => run(id, ...args)))
    const managed = new ManagedUpdates({
      store,
      connections,
      servers: serverUpdates,
      connector,
      desktop: updates,
      installDesktop,
    })
    action('server-inspect', async (id: string, check: boolean) => {
      if (check) await managed.sync(id, 'check')
      return { ...(await serverUpdates.inspect(id, check)), managed: managed.state(id) }
    })
    action('server-upgrade', async (id: string, version: string) => ({
      ...(await serverUpdates.apply(id, version)),
      managed: managed.state(id),
    }))
    clientAction('updates-preview', (id: string) => managed.preview(id))
    clientAction('updates-apply', (id: string, refs: string[]) => managed.apply(id, refs))
    clientAction('updates-allow', (id: string, enabled: boolean) => managed.allow(id, enabled))
    action('connections', () => connections.publicList())
    action('pending-pairings', () => connections.pendingPairings())
    action('resume-pairing', (id: string, device: string) => connections.resumePairing(id, device))
    action('forget-pairing', (id: string, device: string) => connections.forgetPairing(id, device))
    action('prepare-logout', async (id: string) => {
      try {
        return await connections.prepareLogout(id, () => notifications.pause(id))
      } catch (error) {
        notifications.resume(id)
        throw error
      }
    })
    action('logout-summary', (id: string) => connections.logoutSummary(id))
    clientAction('retired-history', (id: string) => connections.retiredHistory(id))
    clientAction('export-retired-history', async (id: string) => {
      const result = await dialog.showSaveDialog(win!, {
        title: t('dialogs:exportRetiredHistory'),
        defaultPath: 'Yuki-retired-history.json',
        filters: [{ name: t('dialogs:retiredHistory'), extensions: ['json'] }],
      })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, connections.exportRetiredHistory(id), {
        encoding: 'utf8',
        mode: 0o600,
      })
      return true
    })
    action('finish-logout', async (id: string, deviceId: string, choice: 'keep' | 'delete') => {
      await connections.finishLogout(id, deviceId, choice)
      native.forget(id)
      if (openTarget?.characterId === id) openTarget = null
    })

    clientAction('issue-link-code', (id: string) => connections.issueLinkCode(id))
    clientAction('link-code-requests', (id: string) => connections.linkCodes(id).list())
    clientAction('verify-link-code', (id: string, request: string) =>
      connections.verifyLinkCode(id, request),
    )
    clientAction('server-info', (id: string) => connections.serverInfo(id))
    clientAction('ssh-change-transport', (id: string, change: TransportChange) =>
      remote.changeTransport(id, change),
    )
    action('export-diagnostics', async () => {
      const result = await dialog.showSaveDialog(win!, {
        title: t('dialogs:exportDiagnostics'),
        defaultPath: `Yuki-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
        filters: [{ name: t('dialogs:diagnostics'), extensions: ['json'] }],
      })
      if (result.canceled || !result.filePath) return false
      const summary = diagnostics(
        store.preferences(),
        {
          version: app.getVersion(),
          platform: process.platform,
          arch: process.arch,
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
        },
        connections.diagnosticCounts(),
      )
      await writeFile(result.filePath, JSON.stringify(summary, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
      })
      return true
    })
    const loginItem = new LoginItem({
      platform: process.platform as BootInfo['platform'],
      packaged: app.isPackaged,
      executable: process.env.APPIMAGE || process.execPath,
      configHome: app.getPath('appData'),
      systemConfigDirectories: (process.env.XDG_CONFIG_DIRS || '/etc/xdg')
        .split(':')
        .filter((root) => root.startsWith('/')),
      get: () => app.getLoginItemSettings(),
      set: (enabled) => app.setLoginItemSettings({ openAtLogin: enabled }),
    })
    action('login-item', (enabled?: boolean) =>
      enabled === undefined ? loginItem.read() : loginItem.set(enabled),
    )
    action('copy', (text: string) => clipboard.writeText(text))
    action('paste', () => clipboard.readText())
    action('application-menu', (position: { x: number; y: number }) => {
      const target = win,
        menu = Menu.getApplicationMenu()
      if (!target || target.isDestroyed() || !menu) return false
      const bounds = target.getContentBounds(),
        zoom = target.webContents.getZoomFactor()
      if (
        !position ||
        !Number.isFinite(position.x) ||
        !Number.isFinite(position.y) ||
        position.x < 0 ||
        position.y < 0 ||
        position.x * zoom > bounds.width ||
        position.y * zoom > bounds.height
      )
        throw new ApiError('validation_error')
      return new Promise<boolean>((resolve) => {
        menu.popup({
          window: target,
          x: Math.round(position.x * zoom),
          y: Math.round(position.y * zoom),
          callback: () => resolve(true),
        })
      })
    })
    const openExternal = async (raw: string) => {
      const url = new URL(raw)
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        throw new ApiError('validation_error')
      const result = await dialog.showMessageBox(win!, {
        type: 'question',
        title: t('dialogs:openLinkTitle'),
        message: t('dialogs:openLinkMessage', { host: url.hostname }),
        detail: url.toString(),
        buttons: [t('dialogs:cancel'), t('dialogs:open')],
        defaultId: 0,
        cancelId: 0,
      })
      if (result.response === 1) await shell.openExternal(url.toString())
    }
    // Only web addresses open; any link can still be copied.
    const linkMenu = (link: string, done = () => {}): Electron.MenuItemConstructorOptions[] => [
      ...(['https:', 'http:'].includes(new URL(link).protocol)
        ? [
            {
              label: t('menu:context.openLink'),
              click: () => {
                void openExternal(link)
                done()
              },
            },
          ]
        : []),
      {
        label: t('menu:context.copyLink'),
        click: () => {
          clipboard.writeText(link)
          done()
        },
      },
    ]
    action('context-menu', (options: { text: string; link?: string; save?: boolean }) => {
      if (
        typeof options.text !== 'string' ||
        (options.link !== undefined && typeof options.link !== 'string')
      )
        throw new ApiError('validation_error')
      return new Promise<'save' | null>((resolve) => {
        const menu = Menu.buildFromTemplate([
          {
            label: t('common:edit.copy'),
            click: () => {
              clipboard.writeText(options.text)
              resolve(null)
            },
          },
          ...(options.link ? linkMenu(options.link, () => resolve(null)) : []),
          ...(options.save
            ? [{ label: t('menu:context.saveAsFile'), click: () => resolve('save') }]
            : []),
        ])
        menu.popup({ window: win!, callback: () => resolve(null) })
      })
    })
    action('selected', (id: string) => {
      connections.connection(id)
      const previous = store.get<string>('selectedCharacterId')
      if (previous && previous !== id) connections.previews.close(previous)
      store.set('selectedCharacterId', id)
      native.selectedCharacter = id
      if (win) setWindowMode(win, false)
    })
    action('open-target', () => openTarget)
    action('acknowledge-target', (target: NavigationTarget) => {
      if (JSON.stringify(openTarget) === JSON.stringify(target)) openTarget = null
    })
    action('subscribe', (id: string) => connections.state(id))
    action('online', () => connections.revive())
    action('reconnect', (id?: string) => connections.reconnect(id))
    powerMonitor.on('resume', () => connections.revive())
    action('external', openExternal)
    action('meta', (server: string) => connections.meta(server))
    action('pair', async (server: string, code: string, label: string) => {
      const result = await connections.pair(server, code, label)
      notifications.resume(result.characterId)
      pairLink = null
      return result
    })
    clientAction('read', (id: string, route: ApiRead) => connections.read(id, route))
    clientAction('models-read', (id: string) => connections.modelBundle(id))
    clientAction('models-apply', (id: string, input: ModelApplyInput) =>
      connections.applyModels(id, input),
    )
    clientAction('models-test', (id: string, input: ModelTestInput) =>
      connections.testModel(id, input),
    )
    clientAction('models-discover', (id: string, input: ModelDiscoverInput) =>
      connections.discoverModels(id, input),
    )
    clientAction('models-stats', (id: string, query: ModelStatsQuery) =>
      connections.modelStats(id, query),
    )
    clientAction('models-account', (id: string) => connections.planAccounts(id))
    let planSignIn: AbortController | undefined
    // The wait for the browser is no operation of the connection: only the two requests around
    // it hold back a sign-out or quitting.
    action('models-sign-in', async (id: string, account: string) => {
      planSignIn?.abort()
      const current = (planSignIn = new AbortController())
      const address = await browserSignIn(
        await connections.activity(id, () => connections.planSignInPage(id, account)),
        t('dialogs:signInAnswered'),
        (page) => shell.openExternal(page),
        current.signal,
      )
      reveal?.()
      return connections.activity(id, () => connections.finishPlanSignIn(id, account, address))
    })
    action('models-cancel-sign-in', () => planSignIn?.abort())
    clientAction('models-sign-out', (id: string, account: string) =>
      connections.signOutPlan(id, account),
    )
    clientAction('plugins-list', async (id: string) => (await connections.plugins(id)).list())
    clientAction('plugins-read', async (id: string, plugin: string, scope: PluginScope) =>
      (await connections.plugins(id)).read(plugin, scope),
    )
    clientAction('plugins-save', async (id: string, plugin: string, input: PluginSave) =>
      (await connections.plugins(id)).save(plugin, input),
    )
    clientAction('plugins-receipt', async (id: string, request: string) =>
      (await connections.plugins(id)).receipt(request),
    )
    clientAction('platforms-read', (id: string) => connections.platforms(id))
    clientAction('platforms-apply', (id: string, input: PlatformApplyInput) =>
      connections.applyPlatform(id, input),
    )
    clientAction('soul-document', (id: string) => connections.soulDocument(id))
    clientAction('soul-edit', (id: string, edit: SoulEdit) => connections.soulEdit(id, edit))
    clientAction('soul-draft', (id: string) => connections.soul(id).draft())
    clientAction('soul-command', (id: string, command: SoulCommand) =>
      connections.soulCommand(id, command),
    )
    clientAction('soul-commands', (id: string) => connections.soul(id).list())
    clientAction('verify-soul-command', (id: string, request: string) =>
      connections.verifySoulCommand(id, request),
    )
    clientAction(
      'letter-decoration',
      (id: string, revision: number, avatarRevision: number, bytes: Uint8Array) => {
        const profile = connections.box(id).cached<Profile>('character')
        if (
          !(bytes instanceof Uint8Array) ||
          bytes.byteLength < 24 ||
          Buffer.from(bytes.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a' ||
          Buffer.from(bytes).readUInt32BE(16) !== 128 ||
          Buffer.from(bytes).readUInt32BE(20) !== 128
        )
          throw new ApiError('validation_error')
        if (
          profile &&
          !profile.avatar &&
          profile.revision === revision &&
          profile.avatar_revision === avatarRevision
        )
          native.decorate(id, native.prepareCharacter(id, profile), bytes)
      },
    )
    clientAction('avatar-bytes', (id: string, sha: string, size: number) =>
      connections.avatarBytes(id, sha, size),
    )
    action('preview-avatar', (server: string) => connections.previewAvatar(server))
    const pickImage = async (title: string) => {
      const picked = await dialog.showOpenDialog(win!, {
        title,
        properties: ['openFile'],
        filters: [
          {
            name: t('dialogs:images'),
            extensions: [
              'png',
              'jpg',
              'jpeg',
              'webp',
              ...(process.platform === 'darwin' ? ['heic', 'heif'] : []),
            ],
          },
        ],
      })
      return picked.canceled || !picked.filePaths[0] ? null : avatarInput(picked.filePaths[0])
    }
    action('pick-avatar', () => pickImage(t('dialogs:chooseAvatar')))
    action('drop-avatar', (path: string) => avatarInput(path))
    action('pick-background', () => pickImage(t('dialogs:chooseBackground')))
    action('drop-background', (path: string) => avatarInput(path))
    action('background-store', (original: Uint8Array, copy: Uint8Array, table: BackdropTable) =>
      backgrounds.store(original, copy, table),
    )
    action('background-blur', (id: string, radius: number, copy: Uint8Array) =>
      backgrounds.blur(id, radius, copy),
    )
    action(
      'background-menu',
      () =>
        new Promise<boolean>((resolve) => {
          Menu.buildFromTemplate([
            { label: t('settings:backdropChange'), click: () => resolve(true) },
          ]).popup({ window: win!, callback: () => resolve(false) })
        }),
    )
    action('paste-avatar', () => {
      const image = clipboard.readImage()
      if (image.isEmpty()) throw new ApiError('unsupported_image')
      // Default file names are data and do not follow the interface language.
      return { filename: '剪貼簿圖片.png', bytes: new Uint8Array(image.toPNG()) }
    })
    clientAction('avatar-command', (id: string, revision: number, bytes?: Uint8Array) =>
      connections.avatarCommand(id, revision, bytes),
    )
    clientAction('avatar-draft', (id: string, request: string) =>
      connections.characterCommands(id).avatarDraft(request),
    )
    clientAction('character-command', (id: string, command: CharacterCommand) =>
      connections.characterCommand(id, command),
    )
    clientAction('character-commands', (id: string) => connections.characterCommands(id).list())
    clientAction('verify-character-command', (id: string, request: string) =>
      connections.verifyCharacterCommand(id, request),
    )
    clientAction('computer-ticket', (id: string, screen?: ComputerScreen) =>
      connections.computerTicket(id, screen),
    )
    clientAction('save-computer-file', async (id: string, path: string) => {
      const item = await connections.computerFile(id, path)
      const target = await dialog.showSaveDialog(win!, {
        defaultPath: item.filename ?? basename(path),
      })
      if (target.canceled || !target.filePath) return false
      await item.cache.save(item.path, item.sha256, target.filePath)
      return true
    })
    clientAction('computer-command', (id: string, command: ComputerCommand) =>
      connections.computerCommand(id, command),
    )
    clientAction('computer-commands', (id: string) => connections.computerCommands(id).list())
    clientAction('verify-computer-command', (id: string, request: string) =>
      connections.verifyComputerCommand(id, request),
    )
    action('keyboard-capture', (captured: boolean) => setKeyboardCapture(win!, captured))
    clientAction('save-screenshot', async (id: string, bytes: Uint8Array) => {
      const connection = connections.connection(id)
      const image = nativeImage.createFromBuffer(Buffer.from(bytes))
      if (image.isEmpty()) throw new ApiError('validation_error')
      const result = await dialog.showSaveDialog(win!, {
        defaultPath: `${connection.name} 電腦截圖.png`,
        filters: [{ name: t('dialogs:pngImages'), extensions: ['png'] }],
      })
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, image.toPNG())
      return true
    })
    clientAction('send', (id: string, text: string, uploads?: string[]) =>
      connections.queue(id, text, uploads).then(({ item }) => item),
    )
    clientAction('uploads', (id: string) => connections.uploads(id).list())
    clientAction('work-command', (id: string, command: WorkCommand, question?: WorkDraftQuestion) =>
      connections.workCommand(id, command, question),
    )
    clientAction('work-commands', (id: string) => connections.commands(id).list())
    clientAction('work-question-drafts', (id: string, work: string) =>
      connections.commands(id).questionDrafts(work),
    )
    clientAction('verify-work-command', (id: string, request: string) =>
      connections.verifyWorkCommand(id, request),
    )
    clientAction(
      'native-answer',
      (id: string, work: string, permission: string, answer: NativeAnswer) =>
        connections.nativeAnswer(id, work, permission, answer),
    )
    clientAction('agent-share', (id: string, command: AgentShareCommand) =>
      connections.agentShare(id, command),
    )
    clientAction('computer-access', (id: string, command: ComputerAccessCommand) =>
      connections.computerAccess(id, command),
    )
    clientAction(
      'work-draft',
      (id: string, work: string, text?: string, question?: WorkDraftQuestion) =>
        connections.commands(id).draft(work, text, question),
    )
    clientAction('attach', async (id: string) => {
      const picked = await dialog.showOpenDialog(win!, {
        title: t('dialogs:attachFiles'),
        properties: ['openFile', 'multiSelections'],
      })
      return picked.canceled
        ? connections.uploads(id).list()
        : connections.stage(id, picked.filePaths)
    })
    clientAction('drop', (id: string, paths: string[]) => connections.stage(id, paths))
    // Pasted content without a file of its own is written out under its name and staged with
    // the other paths, as dropped files are; the staged copy is the upload's, so this one goes.
    const stagePasted = async (
      id: string,
      paths: string[],
      filename: string,
      bytes: Uint8Array,
    ) => {
      const folder = await mkdtemp(join(tmpdir(), 'yuki-paste-'))
      try {
        const path = join(folder, filename)
        await writeFile(path, bytes, { mode: 0o600 })
        return await connections.stage(id, [...paths, path])
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    }
    clientAction('paste-files', (id: string, paths: string[]) => {
      // Copied files carry their paths. A screenshot is picture data without one (an empty path),
      // and some sources give no file at all: the clipboard's image is staged as a PNG.
      const named = paths.filter(Boolean)
      const image = named.length < paths.length || !paths.length ? clipboard.readImage() : null
      // Default file names are data and do not follow the interface language.
      return image && !image.isEmpty()
        ? stagePasted(id, named, '剪貼簿圖片.png', image.toPNG())
        : connections.stage(id, named)
    })
    clientAction('paste-text', (id: string, text: string) => {
      const now = new Date(),
        two = (value: number) => String(value).padStart(2, '0'),
        stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
      return stagePasted(id, [], `粘貼內容-${stamp}.md`, Buffer.from(text))
    })
    clientAction('record', (id: string, bytes: Uint8Array) => connections.record(id, bytes))
    clientAction('retry-upload', (id: string, request: string) =>
      connections.retryUpload(id, request),
    )
    clientAction('remove-upload', (id: string, request: string) => {
      connections.uploads(id).remove(request)
    })
    clientAction('content', (id: string, source: AttachmentSource) =>
      connections.content(id, source),
    )
    clientAction('artifact-content', (id: string, source: ArtifactSource) =>
      connections.artifactContent(id, source),
    )
    clientAction('release-preview', (id: string, previewId: string) =>
      connections.previews.release(id, previewId),
    )
    clientAction('save-artifact', async (id: string, source: ArtifactSource) => {
      const content = await connections.artifact(id, source)
      const picked = await dialog.showSaveDialog(win!, {
        title: t('dialogs:saveTo'),
        defaultPath: basename(content.filename),
      })
      if (picked.canceled || !picked.filePath) return false
      const current = await connections.artifact(id, source)
      await current.cache.save(current.path, current.sha256, picked.filePath)
      connections.savedArtifact(id, source, picked.filePath)
      return true
    })
    clientAction('reveal-artifact', async (id: string, source: ArtifactSource) => {
      const path = connections.savedArtifact(id, source)
      if (!path) throw new ApiError('local_file_missing')
      try {
        await stat(path)
      } catch {
        throw new ApiError('local_file_missing')
      }
      shell.showItemInFolder(path)
    })
    const materializeArtifact = async (id: string, source: ArtifactSource) => {
      const content = await connections.artifact(id, source)
      const directory = join(content.cache.exportRoot, content.sha256)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const path = join(directory, basename(content.filename))
      await content.cache.save(content.path, content.sha256, path)
      return path
    }
    clientAction('open-artifact', async (id: string, source: ArtifactSource) => {
      const error = await shell.openPath(await materializeArtifact(id, source))
      if (error) throw new ApiError('open_failed')
    })
    clientAction('drag-artifact', async (id: string, source: ArtifactSource) => {
      const target = win!
      const path = await materializeArtifact(id, source)
      const icon = await app.getFileIcon(path, { size: 'normal' })
      target.webContents.startDrag({ file: path, icon })
    })
    clientAction('save-content', async (id: string, source: AttachmentSource) => {
      const content = await connections.attachment(id, source)
      const picked = await dialog.showSaveDialog(win!, {
        title: t('dialogs:saveAsFile'),
        defaultPath: basename(content.filename),
      })
      if (picked.canceled || !picked.filePath) return false
      const current = await connections.attachment(id, source)
      await current.cache.save(current.path, current.sha256, picked.filePath)
      return true
    })
    action('microphone', async () => {
      if (
        process.platform === 'darwin' &&
        !(await systemPreferences.askForMediaAccess('microphone'))
      )
        throw new ApiError('microphone_denied')
      microphoneRequested = true
    })
    clientAction('outbox', (id: string, range?: OutboxRange) => connections.outbox(id, range))
    clientAction('verify', (id: string, requestId: string) => connections.verify(id, requestId))
    clientAction('draft', (id: string, text?: string) => connections.box(id).draft(text))
    for (const connection of connections.list()) {
      native.characterName(connection.characterId, connection.name)
      connections.start(connection.characterId)
    }
    // The update queue has no stream event. Resume receipts even after a Desktop restart.
    const pollUpdates = (trigger: 'startup' | 'poll' | 'connector' = 'poll') => {
      for (const { characterId: id, logout } of connections.list()) {
        if (!logout && (trigger !== 'poll' || managed.needsSync(id)))
          void connections
            .activity(id, () => managed.sync(id, trigger))
            .catch(() => {
              /* Retry on the next poll. */
            })
      }
    }
    pollUpdates('startup')
    const updateTimer = setInterval(pollUpdates, 20_000)
    updateTimer.unref()
    app.once('will-quit', () => clearInterval(updateTimer))
    // The Liquid Glass slider (Clear ↔ Tinted) of macOS's Appearance settings: read as a string,
    // which is empty while it was never moved; elsewhere, and unmoved, its middle.
    const glassTint = () => {
      const value =
        process.platform === 'darwin'
          ? systemPreferences.getUserDefault('NSGlassTintAmount', 'string')
          : ''
      return value === '' || !Number.isFinite(Number(value)) ? 0.49 : Number(value)
    }
    const appearance = () => ({
      dark: nativeTheme.shouldUseDarkColors,
      reducedTransparency: nativeTheme.prefersReducedTransparency,
      highContrast: nativeTheme.shouldUseHighContrastColors,
      glassTint: glassTint(),
      // The colour space of the display the window is on: the glass's filter maps are made for it
      // (renderer meniscus-glass: display.ts).
      displayColorSpace: (win && !win.isDestroyed()
        ? screen.getDisplayMatching(win.getBounds())
        : screen.getPrimaryDisplay()
      ).colorSpace,
    })
    ipcMain.handle('yuki:boot', (event): BootInfo => {
      authorize(event)
      return {
        platform: process.platform as BootInfo['platform'],
        nativeMaterial: platformMaterial(),
        gpuCompositing: app.getGPUFeatureStatus().gpu_compositing.startsWith('enabled'),
        version: app.getVersion(),
        deviceLabel: hostname(),
        ...appearance(),
        preferences: store.preferences(),
        language: language(),
        pairLink,
        openTarget,
      }
    })
    ipcMain.handle('yuki:preferences', async (event, patch: PreferencesPatch) => {
      authorize(event)
      const accepted = Array.isArray(patch.customBackdrops)
        ? await backgrounds.accept(patch.customBackdrops)
        : undefined
      const current = store.preferences()
      const before = { ...current }
      const previousPictures = current.customBackdrops
      for (const key of [
        'reducedMotion',
        'highContrast',
        'keepInTray',
        'notifyProactive',
        'notifyWaiting',
        'notifyCompleted',
        'notifyHelp',
      ] as const) {
        if (typeof patch[key] === 'boolean') current[key] = patch[key]
      }
      if (['system', 'light', 'dark'].includes(patch.theme ?? '')) current.theme = patch.theme!
      if (accepted) current.customBackdrops = accepted
      if (
        backdrops.includes(patch.backdrop as never) ||
        (patch.backdrop && chosenBackdrop({ ...current, backdrop: patch.backdrop }))
      )
        current.backdrop = patch.backdrop!
      // A picture of one's own is the backdrop only while it is kept.
      if (!backdrops.includes(current.backdrop as never) && !chosenBackdrop(current))
        current.backdrop = defaultPreferences.backdrop
      if (patch.timeZone === 'Asia/Taipei' || patch.timeZone === 'system')
        current.timeZone = patch.timeZone
      if (languagePreferences.includes(patch.language!)) current.language = patch.language!
      if (
        (patch.updateChannel === 'stable' || patch.updateChannel === 'beta') &&
        !['preparing', 'installing'].includes(updates.state().phase)
      ) {
        current.updateChannel = patch.updateChannel
        void updates.channel(current.updateChannel).catch(() => {})
      }
      if (patch.sendKey === 'enter' || patch.sendKey === 'command-enter')
        current.sendKey = patch.sendKey
      if (typeof patch.transparency === 'number' && Number.isFinite(patch.transparency))
        current.transparency = Math.max(0, Math.min(100, Math.round(patch.transparency)))
      if (typeof patch.sidebarWidth === 'number' && Number.isFinite(patch.sidebarWidth))
        current.sidebarWidth = Math.max(220, Math.min(320, patch.sidebarWidth))
      if (typeof patch.inspectorWidth === 'number' && Number.isFinite(patch.inspectorWidth))
        current.inspectorWidth = Math.max(320, Math.min(560, patch.inspectorWidth))
      store.set('appearance', current)
      notifications.preferencesChanged(before, current, connections)
      if (accepted) await backgrounds.removeUnused(previousPictures, accepted)
      native.update(current)
      nativeTheme.themeSource = current.theme
      if (win) applyWindowAppearance(win, current)
      // Everything built from now on (menus, tray, notifications, dialogs) uses the new language.
      if (shownLanguage(current) !== language()) {
        setLanguage(shownLanguage(current))
        installMenu(() => win)
        native.relocalize()
        win?.webContents.send('yuki:language', language())
      }
      return current
    })
    nativeTheme.on('updated', () => win?.webContents.send('yuki:theme', appearance()))
    // The slider can be moved while Yuki is open: read again whenever the window comes forward.
    app.on('browser-window-focus', () => win?.webContents.send('yuki:theme', appearance()))
    screen.on('display-metrics-changed', () => win?.webContents.send('yuki:theme', appearance()))
    const openWindow = () => {
      const created = createWindow(
        store,
        !connections.publicList().some((connection) => !connection.needsPairing),
      )
      win = created
      // Every text surface without its own menu gets the platform's ordinary one.
      created.webContents.on('context-menu', (_event, params) => {
        const can = params.editFlags
        const suggestions = params.dictionarySuggestions.map((word) => ({
          label: word,
          click: () => created.webContents.replaceMisspelling(word),
        }))
        const items: Electron.MenuItemConstructorOptions[] = params.isEditable
          ? [
              ...suggestions,
              ...(suggestions.length ? [{ type: 'separator' as const }] : []),
              { label: t('common:edit.undo'), role: 'undo', enabled: can.canUndo },
              { label: t('common:edit.redo'), role: 'redo', enabled: can.canRedo },
              { type: 'separator' },
              { label: t('common:edit.cut'), role: 'cut', enabled: can.canCut },
              { label: t('common:edit.copy'), role: 'copy', enabled: can.canCopy },
              { label: t('common:edit.paste'), role: 'paste', enabled: can.canPaste },
              { label: t('common:edit.selectAll'), role: 'selectAll', enabled: can.canSelectAll },
            ]
          : params.selectionText
            ? [{ label: t('common:edit.copy'), role: 'copy' }]
            : []
        if (params.linkURL)
          items.push(
            ...(items.length ? [{ type: 'separator' as const }] : []),
            ...linkMenu(params.linkURL),
          )
        if (items.length) Menu.buildFromTemplate(items).popup({ window: created })
      })
      let closeAllowed = false
      created.on('close', (event) => {
        if (quitAllowed || closeAllowed) return
        if (!store.preferences().keepInTray) {
          event.preventDefault()
          app.quit()
        } else {
          event.preventDefault()
          void askToLeave().then((allowed) => {
            if (allowed && !created.isDestroyed()) {
              closeAllowed = true
              created.close()
            }
          })
        }
      })
      created.webContents.on('render-process-gone', () => {
        leaveReady = undefined
        leaving?.resolve(true)
      })
      created.on('session-end', () => {
        quitAllowed = true
      })
      created.once('closed', () => {
        leaving?.resolve(false)
        leaveReady = undefined
        if (win === created) win = undefined
      })
      installMenu(() => win)
    }
    openWindow()
    reveal = () => {
      if (!win) {
        openWindow()
        return
      }
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      // Like the first show, a tray reveal need not produce an occlusion event.
      win.webContents.send('yuki:window-shown', windowShown(win))
    }
    app.on('activate', () => {
      reveal?.()
    })
    app.on('browser-window-focus', () => connections.revive())
    app.on('window-all-closed', () => {
      if (!store.preferences().keepInTray) app.quit()
    })
    let resourcesClosed = false
    let closing: Promise<void> | undefined
    app.on('will-quit', (event) => {
      if (resourcesClosed) return
      event.preventDefault()
      if (closing) return
      closingResources = true
      closing = notifications
        .close()
        .then(() => connections.close())
        .then(() => connector.close())
        .then(() => {
          native.close()
          if (store.db.open) store.db.close()
          resourcesClosed = true
          // Electron must finish cancelling this will-quit before a new quit request.
          setImmediate(() => app.quit())
        })
        .catch(() => {
          closing = undefined
          void dialog.showMessageBox({
            type: 'error',
            message: t('dialogs:closeFailed'),
          })
        })
    })
  })
}
