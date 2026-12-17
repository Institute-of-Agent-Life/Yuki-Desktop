import type { components as ServerComponents } from './contract.gen'
import type { components } from './contract.gen'
import type { NavigationTarget } from './desktop'
import type { MessageReference } from './message'
import type { ModelsBridge } from './models'
import type { PluginsBridge } from './plugins'
import type { PlatformsBridge } from './platforms'

export const REQUIRED_API_REVISION = 11

export type Meta = ServerComponents['schemas']['Meta'] & {
  server_revision?: string | null
  connector_protocol?: number
}
export type Me = components['schemas']['Me']
export type ProactiveRoute = components['schemas']['ProactiveRoute']
export interface LinkCodeRequest {
  purpose: 'chat' | 'connector'
  requestId: string
  payloadHash: string
  state: 'submitted' | 'result'
  problem: string | null
  result: { code_id: string; expires_at: string } | null
}
export interface LinkCodeReply {
  request: LinkCodeRequest
  code: string | null
}
export type Home = components['schemas']['Home']
export type Profile = ServerComponents['schemas']['CharacterProfile']
export type CharacterStatus = components['schemas']['CharacterStatus']
export type SoulDocument = ServerComponents['schemas']['SoulDocument']
export interface SoulEdit {
  baseRevision: string
  baseContent: string
  draft: string
}
export interface SoulDraft extends SoulEdit {
  remote: SoulDocument
}
export type SoulCommand =
  { kind: 'save'; expectedRevision: string; content: string } | { kind: 'reload' }
export interface SoulCommandItem {
  requestId: string
  command: SoulCommand
  payloadHash: string
  state: 'submitted' | 'result'
  problem: string | null
  result: ServerComponents['schemas']['SoulResult'] | null
  details: Record<string, components['schemas']['JsonValue']> | null
}
export interface AvatarInput {
  filename: string
  bytes: Uint8Array
  sourceSize?: number
}
export interface AvatarCommandItem {
  requestId: string
  action: 'set' | 'reset'
  expectedRevision: number
  state: 'submitted' | 'result'
  problem: string | null
  current: Profile | null
}
export type MemoryFact = components['schemas']['MemoryFactView']
export type MemoryDetail = components['schemas']['MemoryDetail']
export type MemoryPage = components['schemas']['MemoryPage']
export type Automation = components['schemas']['AutomationView']
export type AutomationPage = components['schemas']['AutomationPage']
export type Capabilities = components['schemas']['CharacterCapabilities']
export type CharacterCommand =
  | { kind: 'device-revoke'; deviceId: string }
  | { kind: 'device-delete'; deviceId: string }
  | { kind: 'proactive-route'; expectedRevision: number; bindingId: string }
  | {
      kind: 'profile'
      expectedRevision: number
      displayName: string
      bio: string
      accent: Profile['accent']
    }
  | {
      kind: 'memory'
      factId: number
      expectedRevision: string
      action: 'correct' | 'retract'
      text?: string
    }
  | {
      kind: 'automation'
      automationId: number
      expectedRevision: string
      action: 'pause' | 'resume' | 'delete'
    }
  | {
      kind: 'avatar'
      action: 'set' | 'reset'
      expectedRevision: number
      sha256: string | null
      size: number | null
    }
export interface CharacterCommandItem {
  requestId: string
  command: CharacterCommand
  payloadHash: string
  state: 'submitted' | 'result'
  problem: string | null
  result: components['schemas']['JsonValue'] | null
  details: Record<string, components['schemas']['JsonValue']> | null
}
export type Activity = components['schemas']['Activity']
export type EventsPage = components['schemas']['Events']
export type PublicEvent = components['schemas']['Event']
export type OriginalRequest = components['schemas']['RequestReceipt']
export type MessageResult = components['schemas']['MessageReceipt']
export type Work = components['schemas']['Work']
type PublicStep = components['schemas']['PublicStep']
type StepKindFields = 'kind' | 'tool' | 'action' | 'detail'
/** A step as servers actually send it: before API revision 13 there is no kind, tool, action or detail. */
export type WorkStep = Omit<PublicStep, StepKindFields> & Partial<Pick<PublicStep, StepKindFields>>
export type WorkSteps = Omit<components['schemas']['WorkSteps'], 'steps'> & { steps: WorkStep[] }
export type WorkPage = components['schemas']['WorkPage']
/** A Work a native agent executes on a device (Client API 14); absent on older servers. */
export type Delegation = components['schemas']['Delegation']
/** A pending native request of a delegation, with the original `tool` and `options`. */
export type DelegationRequest = Delegation['pending'][number]
export type DelegationPage = components['schemas']['DelegationPage']
export type NativeAnswerReceipt = components['schemas']['NativeAnswerReceipt']
/** One of the original request's options, or its native answer object. */
export type NativeAnswer = { requestId: string } & (
  | { optionId: string; response?: never }
  | { response: Record<string, components['schemas']['JsonValue']>; optionId?: never }
)
export type ArtifactPage = components['schemas']['ArtifactPage']
/** Sharing a dedicated agent instance with one person in one group (Client API 18). The
 * pinned contract predates these routes, so their shapes are written here. */
export type AgentShareState =
  'active' | 'revoked' | 'device_revoked' | 'instance_removed' | 'environment_changed'
export interface AgentShareScope {
  write_paths: string[]
  network: boolean
  commands: string[]
}
interface AgentShareCommon {
  id: string
  label: string
  state: AgentShareState
  scope: AgentShareScope
  environment: { isolation: 'container' | 'vm'; fingerprint: string }
  group: { space_binding_id: string; platform: string | null; external_id: string | null }
  created_at: string
  revoked_at: string | null
}
/** A run on the owner's instance: its receipt only, never the brief. */
export interface AgentShareOperation {
  operation_id: string
  action: string
  created_at: string
  pending: boolean | null
  status: string | null
  executed: boolean | null
  detached: boolean
}
export interface PublishedAgentShare extends AgentShareCommon {
  instance_id: string
  grantee: { person_id: string; name: string | null }
  operations: AgentShareOperation[]
}
export interface ReceivedAgentShare extends AgentShareCommon {
  provider: string | null
}
export interface ShareableInstance {
  instance_id: string
  label: string | null
  driver: string | null
  device: { id: string; label: string }
  /** What the connector declared (isolation, evidence, dedicated, fingerprint). */
  environment: Record<string, unknown> | null
  shareable: boolean
}
export interface ShareGroup {
  space_binding_id: string
  platform: string
  external_id: string
  members: { person_id: string; name: string | null }[]
}
export interface AgentShares {
  published: PublishedAgentShare[]
  received: ReceivedAgentShare[]
  instances: ShareableInstance[]
  groups: ShareGroup[]
}
/** A resource approval on the owner's shared run: only what the decision needs. */
export interface AgentShareRequest {
  permission_id: string
  grant_id: string
  grant_label: string
  grantee: string | null
  operation_id: string
  tool: string | null
  request: unknown
  /** The native request's own options and body, as the connector sent them. */
  options: unknown
  received_at: string
}
export type AgentShareCommand = { requestId: string } & (
  | {
      action: 'publish'
      instanceId: string
      spaceBindingId: string
      granteePersonId: string
      label: string
      scope: AgentShareScope
    }
  | { action: 'revoke'; grantId: string; stop: boolean }
  | { action: 'stop'; grantId: string; operationId?: string }
  | ({ action: 'answer'; permissionId: string } & (
      | { optionId: string; response?: never }
      | { response: Record<string, components['schemas']['JsonValue']>; optionId?: never }
    ))
)
export type ComputerScreen = 'sandbox' | 'qq-view' | 'qq-control'
export type Computer = components['schemas']['ComputerView']
export type ComputerResult = components['schemas']['ComputerResult']
export type ComputerFiles = components['schemas']['ComputerFiles']
export type ComputerCommand =
  | { action: 'take'; note?: string }
  | { action: 'return' | 'transfer'; leaseId: string; note?: string }
  | { action: 'wake' }
  | { action: 'sleep'; confirmActiveWorkTabs: boolean }
  | { action: 'snapshot'; note?: string }
  | { action: 'restore'; snapshotId: string; confirmActiveWork: boolean }
export interface ComputerCommandItem {
  requestId: string
  command: ComputerCommand
  payloadHash: string
  state: 'submitted' | 'result'
  problem: string | null
  result: ComputerResult | null
  details: Record<string, components['schemas']['JsonValue']> | null
}
export type WorkCommand =
  | {
      kind: 'input'
      workId: string
      text: string
      agentTarget?: components['schemas']['AgentTarget']
    }
  | { kind: 'cancel'; workId: string; expectedRevision: number }
export type WorkDraftQuestion = MessageReference
export interface WorkQuestionDraft {
  question: WorkDraftQuestion
  text: string
}
export interface WorkCommandItem {
  requestId: string
  command: WorkCommand
  payloadHash: string
  state: 'draft' | 'submitted' | 'result'
  result: components['schemas']['JsonValue'] | null
  problem: string | null
  createdAt: number
}

export interface Connection {
  characterId: string
  baseUrl: string
  name: string
  personId: string
  bindingId: string
  conversationId: string
  persistentCredentials: boolean
  /** Connections saved before transports existed have none: they are direct. */
  transport?: import('./ssh').Transport
  deviceId?: string
  needsPairing?: boolean
  credentialProblem?: string
  logout?: { drafts: number; pending: number; attachments: number; choice?: 'keep' | 'delete' }
}
export interface LogoutSummary {
  connection: Connection
  drafts: number
  pending: number
  attachments: number
}
export interface OutboxOwner {
  characterId: string
  personId: string
  bindingId: string
  conversationId: string
}
export interface OutboxItem {
  requestId: string
  body: components['schemas']['MessageBody']
  payloadHash: string
  state: 'draft' | 'submitted' | 'accepted' | 'result'
  eventId: number | null
  problem: string | null
  createdAt: number
}
export type ApiReply<T> =
  | { ok: true; value: T }
  | {
      ok: false
      code: string
      reason?: string
      details?: Record<string, components['schemas']['JsonValue']>
    }
export interface UploadDraft {
  requestId: string
  filename: string
  kind: 'image' | 'video' | 'file' | 'record'
  sha256: string
  size: number
  state: 'draft' | 'submitted' | 'ready' | 'failed'
  mediaId: string | null
  expiresAt: number | null
  problem: string | null
}
export interface AttachmentSource {
  conversationId: string
  eventId: number
  index: number
}
export interface CachedContent {
  saved?: boolean
  preview?: { id: string; url: string }
  bytes: Uint8Array | null
  sha256: string
  mime: string
  filename: string
}
export interface ArtifactSource {
  artifactId: string
  version: string
}
export type ApiRead =
  | {
      kind: 'me' | 'home' | 'character' | 'character-status' | 'computer' | 'proactive-route'
    }
  | { kind: 'memory'; about: 'me' | 'self'; cursor?: string }
  | { kind: 'memory-fact'; factId: number }
  | { kind: 'automations'; scope: 'mine' | 'self' }
  | { kind: 'capabilities' }
  | { kind: 'computer-files'; path: string; cursor?: string }
  | { kind: 'events'; conversationId: string; after?: number; before?: number; limit?: 1 | 50 }
  | { kind: 'request'; requestId: string }
  | { kind: 'work'; workId: string }
  | {
      kind: 'works'
      group: 'active' | 'ended'
      origin: 'all' | 'this_entry' | 'other'
      before?: string
    }
  | { kind: 'steps'; workId: string; after?: string }
  | { kind: 'delegations'; group: 'active' | 'ended' }
  | { kind: 'artifacts'; category: 'all' | 'image' | 'document' | 'code'; cursor?: string }
  | { kind: 'activity'; conversationId: string }
  | { kind: 'agent-shares' | 'agent-share-requests' }

export interface ConversationBridge {
  models: ModelsBridge
  plugins: PluginsBridge
  platforms: PlatformsBridge
  pendingPairings(): Promise<ApiReply<PendingPairing[]>>
  resumePairing(characterId: string, deviceId: string): Promise<ApiReply<Connection>>
  forgetPairing(characterId: string, deviceId: string): Promise<ApiReply<void>>
  prepareLogout(characterId: string): Promise<ApiReply<LogoutSummary>>
  logoutSummary(characterId: string): Promise<ApiReply<LogoutSummary>>
  retiredHistory(characterId: string): Promise<ApiReply<{ table: string; count: number }[]>>
  exportRetiredHistory(characterId: string): Promise<ApiReply<boolean>>
  finishLogout(
    characterId: string,
    deviceId: string,
    choice: 'keep' | 'delete',
  ): Promise<ApiReply<void>>
  issueLinkCode(characterId: string): Promise<ApiReply<LinkCodeReply>>
  linkCodeRequests(characterId: string): Promise<ApiReply<LinkCodeRequest[]>>
  verifyLinkCode(characterId: string, requestId: string): Promise<ApiReply<LinkCodeReply>>
  serverInfo(characterId: string): Promise<ApiReply<Meta>>
  soulDocument(
    characterId: string,
  ): Promise<ApiReply<{ document: SoulDocument; draft: SoulDraft | null }>>
  soulEdit(characterId: string, edit: SoulEdit): Promise<ApiReply<SoulDraft>>
  soulDraft(characterId: string): Promise<ApiReply<SoulDraft | null>>
  soulCommand(characterId: string, command: SoulCommand): Promise<ApiReply<SoulCommandItem>>
  soulCommands(characterId: string): Promise<ApiReply<SoulCommandItem[]>>
  verifySoulCommand(characterId: string, requestId: string): Promise<ApiReply<SoulCommandItem>>
  letterDecoration(
    characterId: string,
    revision: number,
    avatarRevision: number,
    bytes: Uint8Array,
  ): Promise<ApiReply<void>>
  avatarBytes(characterId: string, sha256: string, size: number): Promise<ApiReply<Uint8Array>>
  previewAvatar(server: string): Promise<ApiReply<Uint8Array | null>>
  pickAvatar(): Promise<ApiReply<AvatarInput | null>>
  dropAvatar(file: File): Promise<ApiReply<AvatarInput>>
  pasteAvatar(): Promise<ApiReply<AvatarInput>>
  avatarCommand(
    characterId: string,
    expectedRevision: number,
    bytes?: Uint8Array,
  ): Promise<ApiReply<CharacterCommandItem>>
  avatarDraft(characterId: string, requestId: string): Promise<ApiReply<AvatarInput | null>>
  characterCommand(
    characterId: string,
    command: CharacterCommand,
  ): Promise<ApiReply<CharacterCommandItem>>
  characterCommands(characterId: string): Promise<ApiReply<CharacterCommandItem[]>>
  verifyCharacterCommand(
    characterId: string,
    requestId: string,
  ): Promise<ApiReply<CharacterCommandItem>>
  connections(): Promise<ApiReply<Connection[]>>
  meta(server: string): Promise<ApiReply<Meta>>
  pair(server: string, code: string, label: string): Promise<ApiReply<Connection>>
  read<T>(characterId: string, route: ApiRead): Promise<ApiReply<T>>
  send(characterId: string, text: string, uploads?: string[]): Promise<ApiReply<OutboxItem>>
  uploads(characterId: string): Promise<ApiReply<UploadDraft[]>>
  attach(characterId: string): Promise<ApiReply<UploadDraft[]>>
  drop(characterId: string, files: File[]): Promise<ApiReply<UploadDraft[]>>
  /** Pasted files stage as dropped ones; picture data without a file stages as a PNG. */
  pasteFiles(characterId: string, files: File[]): Promise<ApiReply<UploadDraft[]>>
  /** Long pasted text stages as a Markdown file. */
  pasteText(characterId: string, text: string): Promise<ApiReply<UploadDraft[]>>
  record(characterId: string, bytes: Uint8Array): Promise<ApiReply<UploadDraft>>
  microphone(): Promise<ApiReply<void>>
  retryUpload(characterId: string, requestId: string): Promise<ApiReply<UploadDraft>>
  removeUpload(characterId: string, requestId: string): Promise<ApiReply<void>>
  content(characterId: string, source: AttachmentSource): Promise<ApiReply<CachedContent>>
  saveContent(characterId: string, source: AttachmentSource): Promise<ApiReply<boolean>>
  artifactContent(characterId: string, source: ArtifactSource): Promise<ApiReply<CachedContent>>
  releasePreview(characterId: string, previewId: string): Promise<ApiReply<void>>
  saveArtifact(characterId: string, source: ArtifactSource): Promise<ApiReply<boolean>>
  revealArtifact(characterId: string, source: ArtifactSource): Promise<ApiReply<void>>
  openArtifact(characterId: string, source: ArtifactSource): Promise<ApiReply<void>>
  dragArtifact(characterId: string, source: ArtifactSource): Promise<ApiReply<void>>
  outbox(characterId: string): Promise<ApiReply<(OutboxItem & { sending: boolean })[]>>
  verify(characterId: string, requestId: string): Promise<ApiReply<OutboxItem>>
  workCommand(
    characterId: string,
    command: WorkCommand,
    question?: WorkDraftQuestion,
  ): Promise<ApiReply<WorkCommandItem>>
  workCommands(characterId: string): Promise<ApiReply<WorkCommandItem[]>>
  workQuestionDrafts(characterId: string, workId: string): Promise<ApiReply<WorkQuestionDraft[]>>
  verifyWorkCommand(characterId: string, requestId: string): Promise<ApiReply<WorkCommandItem>>
  /** The device's person answers a delegation's native request directly (Client API 14). */
  nativeAnswer(
    characterId: string,
    workId: string,
    permissionId: string,
    answer: NativeAnswer,
  ): Promise<ApiReply<NativeAnswerReceipt>>
  /** Publish, revoke or stop a shared instance, or answer an approval on it (Client API 18);
   * the same request ID is the same command. */
  agentShare(characterId: string, command: AgentShareCommand): Promise<ApiReply<unknown>>
  workDraft(
    characterId: string,
    workId: string,
    text?: string,
    question?: WorkDraftQuestion,
  ): Promise<ApiReply<string>>
  draft(characterId: string, text?: string): Promise<ApiReply<string>>
  onHint(callback: (characterId: string, kind: string, data: unknown) => void): () => void
  reconnect(): Promise<ApiReply<void>>
  external(url: string): Promise<ApiReply<void>>
  copy(text: string): Promise<ApiReply<void>>
  paste(): Promise<ApiReply<string>>
  selected(characterId: string): Promise<ApiReply<void>>
  acknowledgeTarget(target: NavigationTarget): Promise<ApiReply<void>>
  contextMenu(options: {
    text: string
    link?: string
    save?: boolean
  }): Promise<ApiReply<'save' | null>>
  computerTicket(characterId: string, screen?: ComputerScreen): Promise<ApiReply<string>>
  saveComputerFile(characterId: string, path: string): Promise<ApiReply<boolean>>
  computerCommand(
    characterId: string,
    command: ComputerCommand,
  ): Promise<ApiReply<ComputerCommandItem>>
  computerCommands(characterId: string): Promise<ApiReply<ComputerCommandItem[]>>
  verifyComputerCommand(
    characterId: string,
    requestId: string,
  ): Promise<ApiReply<ComputerCommandItem>>
  keyboardCapture(captured: boolean): Promise<ApiReply<void>>
  saveScreenshot(characterId: string, bytes: Uint8Array): Promise<ApiReply<boolean>>
}

export interface PendingPairing {
  characterId: string
  baseUrl: string
  name: string
  deviceId: string
  persistentCredentials: boolean
  transport?: import('./ssh').Transport
}
