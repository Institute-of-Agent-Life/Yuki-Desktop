import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BootInfo, Command, DesktopBridge } from '../shared/desktop'
import type { ConnectorDriver } from '../shared/connector'
import type { Language } from '../shared/locales'

// The window is created hidden; its show, hide, minimize and restore keep this current.
let shown = false,
  changed = false
const shownListeners = new Set<(shown: boolean) => void>()
const setShown = (value: boolean) => {
  if (shown === value) return
  shown = value
  for (const listener of shownListeners) listener(value)
}
ipcRenderer.on('yuki:window-shown', (_event, value: boolean) => {
  changed = true
  setShown(value)
})
// For a page loaded into an already shown window; a show or hide since then is newer.
// macOS can omit a hide event. Apply actual native visibility before
// distributing the next hint, including while the document remains visible.
ipcRenderer.on('yuki:hint', (_event, _id, _kind, _data, visible: boolean) => {
  changed = true
  setShown(visible)
})
void ipcRenderer.invoke('yuki:window-shown').then((value: boolean) => changed || setShown(value))

// One browser network event belongs to the window, not to each mounted session.
window.addEventListener('online', () => void ipcRenderer.invoke('yuki:online'))

const bridge: DesktopBridge = {
  connector: {
    state: (id) => ipcRenderer.invoke('yuki:connector-state', id),
    install: (separate) => ipcRenderer.invoke('yuki:connector-install', separate),
    adopt: () => ipcRenderer.invoke('yuki:connector-adopt'),
    useInstallation: (input) => ipcRenderer.invoke('yuki:connector-use-installation', input),
    connect: (input) => ipcRenderer.invoke('yuki:connector-connect', input),
    pair: (input) => ipcRenderer.invoke('yuki:connector-pair', input),
    server: (input) => ipcRenderer.invoke('yuki:connector-server', input),
    service: (action) => ipcRenderer.invoke('yuki:connector-service', action),
    control: (holder, id) => ipcRenderer.invoke('yuki:connector-control', holder, id),
    permissionSettings: (permission) =>
      ipcRenderer.invoke('yuki:connector-permission-settings', permission),
    fullAccess: (enabled, id) => ipcRenderer.invoke('yuki:connector-full-access', enabled, id),
    discover: (driver?: ConnectorDriver) => ipcRenderer.invoke('yuki:connector-discover', driver),
    configure: (input, id) => ipcRenderer.invoke('yuki:connector-configure', input, id),
    remove: (instance, id) => ipcRenderer.invoke('yuki:connector-remove', instance, id),
    diagnose: (id) => ipcRenderer.invoke('yuki:connector-diagnose', id),
    exportDiagnostics: () => ipcRenderer.invoke('yuki:connector-export-diagnostics'),
    revealNative: (id) => ipcRenderer.invoke('yuki:connector-reveal-native', id),
    chooseProject: () => ipcRenderer.invoke('yuki:connector-choose-project'),
    chooseExecutable: () => ipcRenderer.invoke('yuki:connector-choose-executable'),
    devices: (id) => ipcRenderer.invoke('yuki:connector-devices', id),
    sessions: (id, instance, cursor) =>
      ipcRenderer.invoke('yuki:connector-sessions', id, instance, cursor),
    operations: (id, work, cursor, device) =>
      ipcRenderer.invoke('yuki:connector-operations', id, work, cursor, device),
    operation: (id, operation, cursor) =>
      ipcRenderer.invoke('yuki:connector-operation', id, operation, cursor),
    terminals: (id, device, cursor) =>
      ipcRenderer.invoke('yuki:connector-terminals', id, device, cursor),
    terminal: (id, run, cursor) => ipcRenderer.invoke('yuki:connector-terminal', id, run, cursor),
    controlTerminal: (id, run, request, action) =>
      ipcRenderer.invoke('yuki:connector-terminal-control', id, run, request, action),
    terminalControl: (id, run, request) =>
      ipcRenderer.invoke('yuki:connector-terminal-control-read', id, run, request),
    submit: (id, input) => ipcRenderer.invoke('yuki:connector-submit', id, input),
  },
  localBot: {
    presets: () => ipcRenderer.invoke('yuki:local-bot-presets'),
    state: () => ipcRenderer.invoke('yuki:local-bot-state'),
    chooseDirectory: () => ipcRenderer.invoke('yuki:local-bot-directory'),
    deploy: (input) => ipcRenderer.invoke('yuki:local-bot-deploy', input),
    start: () => ipcRenderer.invoke('yuki:local-bot-start'),
    stop: () => ipcRenderer.invoke('yuki:local-bot-stop'),
    connect: () => ipcRenderer.invoke('yuki:local-bot-connect'),
    enableSnowLuma: (image) => ipcRenderer.invoke('yuki:local-bot-snowluma', image),
    existingSnowLuma: (id, control) =>
      ipcRenderer.invoke('yuki:local-bot-existing-snowluma', id, control),
    startSnowLuma: () => ipcRenderer.invoke('yuki:local-bot-snowluma-start'),
    stopSnowLuma: () => ipcRenderer.invoke('yuki:local-bot-snowluma-stop'),
    restartSnowLuma: () => ipcRenderer.invoke('yuki:local-bot-snowluma-restart'),
    disableSnowLuma: () => ipcRenderer.invoke('yuki:local-bot-snowluma-disable'),
    onProgress(callback) {
      const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message)
      ipcRenderer.on('yuki:local-bot-progress', listener)
      return () => ipcRenderer.removeListener('yuki:local-bot-progress', listener)
    },
  },
  ssh: {
    probe: (host, port) => ipcRenderer.invoke('yuki:ssh-probe', host, port),
    forgetHost: (host, port) => ipcRenderer.invoke('yuki:ssh-forget-host', host, port),
    chooseKey: () => ipcRenderer.invoke('yuki:ssh-choose-key'),
    pair: (input) => ipcRenderer.invoke('yuki:ssh-pair', input),
    changeTransport: (id, change) => ipcRenderer.invoke('yuki:ssh-change-transport', id, change),
    logs: (id) => ipcRenderer.invoke('yuki:ssh-logs', id),
    snowLuma: (id, image) => ipcRenderer.invoke('yuki:ssh-snowluma', id, image),
    snowLumaAction: (id, action) => ipcRenderer.invoke('yuki:ssh-snowluma-action', id, action),
  },
  serverUpdates: {
    inspect: (id, check) => ipcRenderer.invoke('yuki:server-inspect', id, check),
    apply: (id, version) => ipcRenderer.invoke('yuki:server-upgrade', id, version),
    preview: (id) => ipcRenderer.invoke('yuki:updates-preview', id),
    applyAll: (id, refs) => ipcRenderer.invoke('yuki:updates-apply', id, refs),
    allow: (id, enabled) => ipcRenderer.invoke('yuki:updates-allow', id, enabled),
  },
  remoteDeploy: {
    state: () => ipcRenderer.invoke('yuki:remote-deploy-state'),
    check: (access) => ipcRenderer.invoke('yuki:remote-deploy-check', access),
    installDocker: (access, mirror) =>
      ipcRenderer.invoke('yuki:remote-deploy-install-docker', access, mirror),
    prepare: (access) => ipcRenderer.invoke('yuki:remote-deploy-prepare', access),
    deploy: (input) => ipcRenderer.invoke('yuki:remote-deploy', input),
    onProgress(callback) {
      const listener = (
        _event: Electron.IpcRendererEvent,
        step: import('../shared/ssh').RemoteDeployStep,
      ) => callback(step)
      ipcRenderer.on('yuki:remote-deploy-progress', listener)
      return () => ipcRenderer.removeListener('yuki:remote-deploy-progress', listener)
    },
  },
  client: {
    models: {
      read: (id) => ipcRenderer.invoke('yuki:models-read', id),
      apply: (id, input) => ipcRenderer.invoke('yuki:models-apply', id, input),
      test: (id, input) => ipcRenderer.invoke('yuki:models-test', id, input),
      discover: (id, input) => ipcRenderer.invoke('yuki:models-discover', id, input),
      stats: (id, query) => ipcRenderer.invoke('yuki:models-stats', id, query),
      account: (id) => ipcRenderer.invoke('yuki:models-account', id),
      signIn: (id, account) => ipcRenderer.invoke('yuki:models-sign-in', id, account),
      cancelSignIn: () => ipcRenderer.invoke('yuki:models-cancel-sign-in'),
      signOut: (id, account) => ipcRenderer.invoke('yuki:models-sign-out', id, account),
    },
    plugins: {
      list: (id) => ipcRenderer.invoke('yuki:plugins-list', id),
      read: (id, plugin, scope) => ipcRenderer.invoke('yuki:plugins-read', id, plugin, scope),
      save: (id, plugin, input) => ipcRenderer.invoke('yuki:plugins-save', id, plugin, input),
      receipt: (id, request) => ipcRenderer.invoke('yuki:plugins-receipt', id, request),
    },
    platforms: {
      read: (id) => ipcRenderer.invoke('yuki:platforms-read', id),
      apply: (id, input) => ipcRenderer.invoke('yuki:platforms-apply', id, input),
    },
    pendingPairings: () => ipcRenderer.invoke('yuki:pending-pairings'),
    resumePairing: (id, device) => ipcRenderer.invoke('yuki:resume-pairing', id, device),
    forgetPairing: (id, device) => ipcRenderer.invoke('yuki:forget-pairing', id, device),
    prepareLogout: (id) => ipcRenderer.invoke('yuki:prepare-logout', id),
    logoutSummary: (id) => ipcRenderer.invoke('yuki:logout-summary', id),
    retiredHistory: (id) => ipcRenderer.invoke('yuki:retired-history', id),
    exportRetiredHistory: (id) => ipcRenderer.invoke('yuki:export-retired-history', id),
    finishLogout: (id, device, choice) =>
      ipcRenderer.invoke('yuki:finish-logout', id, device, choice),
    issueLinkCode: (id) => ipcRenderer.invoke('yuki:issue-link-code', id),
    linkCodeRequests: (id) => ipcRenderer.invoke('yuki:link-code-requests', id),
    verifyLinkCode: (id, request) => ipcRenderer.invoke('yuki:verify-link-code', id, request),
    serverInfo: (id) => ipcRenderer.invoke('yuki:server-info', id),
    soulDocument: (id) => ipcRenderer.invoke('yuki:soul-document', id),
    soulEdit: (id, edit) => ipcRenderer.invoke('yuki:soul-edit', id, edit),
    soulDraft: (id) => ipcRenderer.invoke('yuki:soul-draft', id),
    soulCommand: (id, command) => ipcRenderer.invoke('yuki:soul-command', id, command),
    soulCommands: (id) => ipcRenderer.invoke('yuki:soul-commands', id),
    verifySoulCommand: (id, request) => ipcRenderer.invoke('yuki:verify-soul-command', id, request),
    letterDecoration: (id, revision, avatarRevision, bytes) =>
      ipcRenderer.invoke('yuki:letter-decoration', id, revision, avatarRevision, bytes),
    avatarBytes: (id, sha, size) => ipcRenderer.invoke('yuki:avatar-bytes', id, sha, size),
    previewAvatar: (server) => ipcRenderer.invoke('yuki:preview-avatar', server),
    pickAvatar: () => ipcRenderer.invoke('yuki:pick-avatar'),
    dropAvatar: (file) => ipcRenderer.invoke('yuki:drop-avatar', webUtils.getPathForFile(file)),
    pasteAvatar: () => ipcRenderer.invoke('yuki:paste-avatar'),
    avatarCommand: (id, revision, bytes) =>
      ipcRenderer.invoke('yuki:avatar-command', id, revision, bytes),
    avatarDraft: (id, request) => ipcRenderer.invoke('yuki:avatar-draft', id, request),
    characterCommand: (id, command) => ipcRenderer.invoke('yuki:character-command', id, command),
    characterCommands: (id) => ipcRenderer.invoke('yuki:character-commands', id),
    verifyCharacterCommand: (id, request) =>
      ipcRenderer.invoke('yuki:verify-character-command', id, request),
    reconnect: (id) => ipcRenderer.invoke('yuki:reconnect', id),
    external: (url) => ipcRenderer.invoke('yuki:external', url),
    copy: (text) => ipcRenderer.invoke('yuki:copy', text),
    paste: () => ipcRenderer.invoke('yuki:paste'),
    selected: (id) => ipcRenderer.invoke('yuki:selected', id),
    acknowledgeTarget: (target) => ipcRenderer.invoke('yuki:acknowledge-target', target),
    contextMenu: (options) => ipcRenderer.invoke('yuki:context-menu', options),
    computerTicket: (id, screen) => ipcRenderer.invoke('yuki:computer-ticket', id, screen),
    saveComputerFile: (id, path) => ipcRenderer.invoke('yuki:save-computer-file', id, path),
    computerCommand: (id, command) => ipcRenderer.invoke('yuki:computer-command', id, command),
    computerCommands: (id) => ipcRenderer.invoke('yuki:computer-commands', id),
    verifyComputerCommand: (id, request) =>
      ipcRenderer.invoke('yuki:verify-computer-command', id, request),
    keyboardCapture: (captured) => ipcRenderer.invoke('yuki:keyboard-capture', captured),
    saveScreenshot: (id, bytes) => ipcRenderer.invoke('yuki:save-screenshot', id, bytes),
    connections: () => ipcRenderer.invoke('yuki:connections'),
    meta: (server) => ipcRenderer.invoke('yuki:meta', server),
    pair: (server, code, label) => ipcRenderer.invoke('yuki:pair', server, code, label),
    read: (id, route) => ipcRenderer.invoke('yuki:read', id, route),
    send: (id, text, uploads) => ipcRenderer.invoke('yuki:send', id, text, uploads),
    uploads: (id) => ipcRenderer.invoke('yuki:uploads', id),
    attach: (id) => ipcRenderer.invoke('yuki:attach', id),
    drop: (id, files) =>
      ipcRenderer.invoke(
        'yuki:drop',
        id,
        files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
      ),
    pasteFiles: (id, files) =>
      ipcRenderer.invoke(
        'yuki:paste-files',
        id,
        files.map((file) => webUtils.getPathForFile(file)),
      ),
    pasteText: (id, text) => ipcRenderer.invoke('yuki:paste-text', id, text),
    record: (id, bytes) => ipcRenderer.invoke('yuki:record', id, bytes),
    microphone: () => ipcRenderer.invoke('yuki:microphone'),
    retryUpload: (id, request) => ipcRenderer.invoke('yuki:retry-upload', id, request),
    removeUpload: (id, request) => ipcRenderer.invoke('yuki:remove-upload', id, request),
    content: (id, source) => ipcRenderer.invoke('yuki:content', id, source),
    saveContent: (id, source) => ipcRenderer.invoke('yuki:save-content', id, source),
    artifactContent: (id, source) => ipcRenderer.invoke('yuki:artifact-content', id, source),
    releasePreview: (id, previewId) => ipcRenderer.invoke('yuki:release-preview', id, previewId),
    saveArtifact: (id, source) => ipcRenderer.invoke('yuki:save-artifact', id, source),
    revealArtifact: (id, source) => ipcRenderer.invoke('yuki:reveal-artifact', id, source),
    openArtifact: (id, source) => ipcRenderer.invoke('yuki:open-artifact', id, source),
    dragArtifact: (id, source) => ipcRenderer.invoke('yuki:drag-artifact', id, source),
    outbox: (id, range) => ipcRenderer.invoke('yuki:outbox', id, range),
    verify: (id, requestId) => ipcRenderer.invoke('yuki:verify', id, requestId),
    workCommand: (id, command, question) =>
      ipcRenderer.invoke('yuki:work-command', id, command, question),
    workCommands: (id) => ipcRenderer.invoke('yuki:work-commands', id),
    workQuestionDrafts: (id, work) => ipcRenderer.invoke('yuki:work-question-drafts', id, work),
    verifyWorkCommand: (id, request) => ipcRenderer.invoke('yuki:verify-work-command', id, request),
    nativeAnswer: (id, work, permission, answer) =>
      ipcRenderer.invoke('yuki:native-answer', id, work, permission, answer),
    agentShare: (id, command) => ipcRenderer.invoke('yuki:agent-share', id, command),
    computerAccess: (id, command) => ipcRenderer.invoke('yuki:computer-access', id, command),
    workDraft: (id, work, text, question) =>
      ipcRenderer.invoke('yuki:work-draft', id, work, text, question),
    draft: (id, text) => ipcRenderer.invoke('yuki:draft', id, text),
    onHint(callback, connectionId) {
      let replay = connectionId
      const listener = (
        _event: Electron.IpcRendererEvent,
        id: string,
        kind: string,
        data: unknown,
      ) => {
        if (id === replay && kind === 'connection') replay = undefined
        callback(id, kind, data)
      }
      ipcRenderer.on('yuki:hint', listener)
      if (connectionId)
        void ipcRenderer.invoke('yuki:subscribe', connectionId).then((result) => {
          if (replay && result.ok && result.value) callback(replay, 'connection', result.value)
        })
      return () => {
        replay = undefined
        ipcRenderer.removeListener('yuki:hint', listener)
      }
    },
  },
  updates: {
    state: () => ipcRenderer.invoke('yuki:update-state'),
    check: () => ipcRenderer.invoke('yuki:update-check'),
    download: () => ipcRenderer.invoke('yuki:update-download'),
    cancel: () => ipcRenderer.invoke('yuki:update-cancel'),
    install: () => ipcRenderer.invoke('yuki:update-install'),
    onChange(callback) {
      const listener = (
        _event: Electron.IpcRendererEvent,
        state: import('../shared/updates').UpdateState,
      ) => callback(state)
      ipcRenderer.on('yuki:update', listener)
      return () => ipcRenderer.removeListener('yuki:update', listener)
    },
  },
  boot: () => ipcRenderer.invoke('yuki:boot'),
  backgrounds: {
    pick: () => ipcRenderer.invoke('yuki:pick-background'),
    drop: (file) => ipcRenderer.invoke('yuki:drop-background', webUtils.getPathForFile(file)),
    store: (original, copy, table) =>
      ipcRenderer.invoke('yuki:background-store', original, copy, table),
    blur: (id, radius, copy) => ipcRenderer.invoke('yuki:background-blur', id, radius, copy),
    menu: () => ipcRenderer.invoke('yuki:background-menu'),
  },
  onLeaveRequest(callback) {
    const listener = (_event: Electron.IpcRendererEvent, request: string) => callback(request)
    ipcRenderer.on('yuki:leave-request', listener)
    void ipcRenderer.invoke('yuki:leave-ready').catch(() => {})
    return () => ipcRenderer.removeListener('yuki:leave-request', listener)
  },
  leaveResponse: (request, allowed) => {
    void ipcRenderer.invoke('yuki:leave-response', request, allowed).catch(() => {})
  },
  applicationMenu: (position) => ipcRenderer.invoke('yuki:application-menu', position),
  preferences: (patch) => ipcRenderer.invoke('yuki:preferences', patch),
  loginItem: (enabled) => ipcRenderer.invoke('yuki:login-item', enabled),
  exportDiagnostics: () => ipcRenderer.invoke('yuki:export-diagnostics'),
  onCommand(callback) {
    const listener = (_event: Electron.IpcRendererEvent, command: Command) => callback(command)
    ipcRenderer.on('yuki:command', listener)
    return () => ipcRenderer.removeListener('yuki:command', listener)
  },
  windowShown: () => shown,
  onWindowShown(callback) {
    shownListeners.add(callback)
    return () => shownListeners.delete(callback)
  },
  onTheme(callback) {
    const listener = (
      _event: Electron.IpcRendererEvent,
      theme: Pick<
        BootInfo,
        'dark' | 'reducedTransparency' | 'highContrast' | 'glassTint' | 'displayColorSpace'
      >,
    ) => callback(theme)
    ipcRenderer.on('yuki:theme', listener)
    return () => ipcRenderer.removeListener('yuki:theme', listener)
  },
  onLanguage(callback) {
    const listener = (_event: Electron.IpcRendererEvent, language: Language) => callback(language)
    ipcRenderer.on('yuki:language', listener)
    return () => ipcRenderer.removeListener('yuki:language', listener)
  },
  onPairLink(callback) {
    const listener = (_event: Electron.IpcRendererEvent, link: string) => callback(link)
    ipcRenderer.on('yuki:pair-link', listener)
    return () => ipcRenderer.removeListener('yuki:pair-link', listener)
  },
  onOpenTarget(callback) {
    let active = true
    const listener = (
      _event: Electron.IpcRendererEvent,
      target: import('../shared/desktop').NavigationTarget,
    ) => callback(target)
    ipcRenderer.on('yuki:open-target', listener)
    void ipcRenderer.invoke('yuki:open-target').then((result) => {
      if (active && result.ok && result.value) callback(result.value)
    })
    return () => {
      active = false
      ipcRenderer.removeListener('yuki:open-target', listener)
    }
  },
}
contextBridge.exposeInMainWorld('yuki', bridge)
