import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ArrowLeft,
  BriefcaseBusiness,
  Folder,
  Maximize2,
  Minimize2,
  MessageCircle,
  Monitor,
  Laptop,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  Snowflake,
  X,
} from 'lucide-react'
import { columns, centerColumnMinimum } from '../../main/geometry'
import { useSessionActive, useWorkspace } from '../state/workspace'
import { Button, Capsule, IconButton, Segmented } from './Controls'
import { UpdateReadyButton } from './Updates'
import { PresenceCard } from './PresenceCard'
import type { View } from '../../shared/desktop'
import styles from '../App.module.css'
import { useCommands } from '../state/commands'
import { requestNavigation } from '../state/navigation'
import { useWorkspaceMotion } from '../motion/workspace'
import { ApplicationMenu } from './ApplicationMenu'
import { Sidebar, SidebarGroup, SidebarItem, Splitter, useGlass } from 'meniscus-glass/react'
import { EdgeFade, useScrolledUnder } from './EdgeFade'
import { useTranslation } from '../i18n'

interface Props {
  name: string
  avatar?: ReactNode
  roleSwitcher?: ReactNode
  status: string
  presence?: 'running' | 'waiting' | 'done' | 'offline'
  platform: string
  children: ReactNode
  inspector?: ReactNode
  inspectorTitle?: string
  entries?: ReactNode
  onChat?(): void
  onSettings?: () => void
  toolbar?: ReactNode
  toolbarTitle?: ReactNode
  mainConversation?: boolean
}
const workspaceViews = [
  ['works', BriefcaseBusiness],
  ['files', Folder],
  ['computer', Monitor],
  ['local', Laptop],
] as const
const views = ['chat', ...workspaceViews.map(([view]) => view), 'about', 'settings']

export function Workspace(props: Props) {
  const { t } = useTranslation(['workspace', 'common'])
  const [main, scrolled] = useScrolledUnder<HTMLElement>()
  const state = useWorkspace()
  const active = useSessionActive()
  const focusMode = state.focusMode
  const inspector = state.inspector
  const selectedView = state.view
  const selectView = (view: View) =>
    requestNavigation(() => {
      if (view === 'chat' && props.onChat) props.onChat()
      else state.setView(view)
    })
  const [width, setWidth] = useState(window.innerWidth)
  const [overlaySidebar, setOverlaySidebar] = useState(false)
  const toggleSidebar = () => {
    if (focusMode)
      requestNavigation(() => {
        state.patch({ focusMode: false, sidebar: true })
        if (width < 1100) setOverlaySidebar(true)
      })
    else if (width < 1100) setOverlaySidebar((value) => !value)
    else state.toggle('sidebar')
  }
  const root = useRef<HTMLDivElement>(null)
  const closeInspector = () => {
    const close = () => {
      state.patch({ inspector: false, focusMode: false })
      requestAnimationFrame(() => {
        const target =
          root.current?.querySelector<HTMLButtonElement>(
            '[data-region="toolbar"] button[data-toggle="inspector"]',
          ) ?? root.current?.querySelector<HTMLButtonElement>('[data-region="toolbar"] button')
        if (target?.offsetWidth && !target.closest('[inert]')) target.focus()
      })
    }
    if (focusMode) requestNavigation(close)
    else close()
  }
  const toggleInspector = () => {
    if (inspector || focusMode) closeInspector()
    else state.toggle('inspector')
  }
  const inspectorTabs = (['work', 'computer', 'files'] as const).map((value) => ({
    value,
    label: t(`workspace:inspectorTab.${value}`),
  }))
  const selectedTab = state.inspectorTab
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useCommands((command) => {
    if (command === 'sidebar') toggleSidebar()
    else if (command === 'inspector') toggleInspector()
    else if (command === 'focus-mode') state.toggle('focusMode')
    else if (command !== 'settings' && views.includes(command)) selectView(command as View)
  })
  const layout = columns(
    width,
    state.sidebarWidth,
    state.inspectorWidth,
    state.sidebar,
    inspector,
    !state.inspectorWidthCustom,
  )
  const sidebar = layout.overlaySidebar ? overlaySidebar : state.sidebar
  const detailLayer = layout.overlayInspector && !focusMode
  const detailPage = inspector && detailLayer
  const left = focusMode ? 0 : layout.sidebar
  const right = focusMode ? 0 : layout.inspector
  const sidebarRef = useRef<HTMLElement>(null)
  const sidebarId = useId()
  const inspectorRef = useRef<HTMLElement>(null)
  const showInspector = useWorkspaceMotion(root, sidebarRef, inspectorRef, {
    active,
    view: selectedView,
    width,
    focus: focusMode,
    left,
    right,
    sidebarOpen: !focusMode && sidebar,
    sidebarOverlay: layout.overlaySidebar,
    inspectorOpen: inspector || focusMode,
    detailPage: detailLayer,
  })
  const detailHeader = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (detailPage && active) detailHeader.current?.querySelector('button')?.focus()
  }, [active, detailPage])
  return (
    <div
      ref={root}
      className={`${styles.shell} ${props.platform === 'darwin' ? styles.macWorkspace : ''} ${showInspector && !detailLayer ? styles.splitWorkspace : ''}`}
      data-focus-mode={focusMode ? '' : undefined}
      style={
        {
          '--workspace-left': `${left}px`,
          '--workspace-right': `${right}px`,
        } as CSSProperties
      }
      onKeyDown={(event) => {
        // A floating sidebar closes on Escape within it, and prevents it.
        if (event.defaultPrevented || (event.target as HTMLElement).closest('dialog')) return
        if (event.key === 'Escape') {
          if (inspector || focusMode) closeInspector()
          else if (layout.overlaySidebar && overlaySidebar) setOverlaySidebar(false)
        }
        if (event.key === 'F6') {
          event.preventDefault()
          const regions = [
            ...(root.current?.querySelectorAll<HTMLElement>('[data-region]') ?? []),
          ].filter(
            (element) =>
              element.offsetWidth > 0 &&
              !element.closest('[inert]') &&
              getComputedStyle(element).visibility !== 'hidden',
          )
          const currentRegion = [...regions]
            .reverse()
            .find((element) => element.contains(document.activeElement))
          const current = currentRegion ? regions.indexOf(currentRegion) : -1
          const region = regions[(current + 1) % regions.length]
          ;(
            region?.querySelector<HTMLElement>('button,input,textarea,[tabindex="0"]') ?? region
          )?.focus()
        }
      }}
    >
      {!focusMode && (
        <>
          <Sidebar
            ref={sidebarRef}
            id={sidebarId}
            label={t('workspace:navigation')}
            open={sidebar}
            overlay={layout.overlaySidebar}
            onOpenChange={setOverlaySidebar}
            data-region="sidebar"
            className={styles.sidebar}
            style={{ gridColumn: 1, gridRow: 1 }}
          >
            {props.roleSwitcher ?? (
              <PresenceCard
                name={props.name}
                status={props.status}
                color={props.presence}
                avatar={props.avatar}
              />
            )}
            <SidebarGroup label={t('workspace:group.chat')}>
              <SidebarItem
                icon={<MessageCircle size={16} />}
                selected={selectedView === 'chat' && props.mainConversation !== false}
                onClick={() => selectView('chat')}
              >
                {t('workspace:view.chat')}
              </SidebarItem>
              {props.entries}
            </SidebarGroup>
            <SidebarGroup label={t('workspace:group.workspace')}>
              {workspaceViews.map(([view, Icon]) => (
                <SidebarItem
                  key={view}
                  icon={<Icon size={16} />}
                  selected={selectedView === view}
                  onClick={() => selectView(view)}
                >
                  {view === 'computer'
                    ? t('workspace:computerOf', { name: props.name })
                    : t(`workspace:view.${view}`)}
                </SidebarItem>
              ))}
            </SidebarGroup>
            <div className={styles.navSpacer} />
            <SidebarItem
              icon={<Snowflake size={16} />}
              selected={selectedView === 'about'}
              onClick={() => selectView('about')}
            >
              {t('workspace:aboutOf', { name: props.name })}
            </SidebarItem>
            <SidebarItem
              icon={<Settings2 size={16} />}
              onClick={() => {
                requestNavigation(() => {
                  if (props.onSettings) props.onSettings()
                  else state.setView('settings')
                })
              }}
            >
              {t('workspace:view.settings')}
            </SidebarItem>
          </Sidebar>
          {layout.sidebar > 0 && (
            <Splitter
              aria-label={t('workspace:resizeSidebar')}
              value={layout.sidebar}
              min={220}
              max={Math.min(320, width - layout.inspector - centerColumnMinimum)}
              onChange={(value) => state.setWidth('sidebarWidth', value)}
              onReset={() => state.setWidth('sidebarWidth', null)}
              style={{ gridColumn: 2, gridRow: 1 }}
            />
          )}
        </>
      )}
      <section
        ref={main}
        data-region="main"
        className={`${styles.main} ${detailPage ? styles.behindDetail : ''}`}
        inert={detailPage}
        style={{ gridColumn: focusMode ? 1 : 3, gridRow: 1 }}
      >
        <EdgeFade shown={scrolled} />
        <header
          data-region="toolbar"
          className={`${styles.toolbar} ${props.toolbar ? styles.customToolbar : ''} ${scrolled ? styles.toolbarScrolled : ''}`}
        >
          <Capsule>
            <IconButton
              label={t('workspace:sidebar')}
              aria-controls={sidebarId}
              aria-expanded={!focusMode && sidebar}
              onClick={toggleSidebar}
            >
              <PanelLeft size={16} />
            </IconButton>
          </Capsule>
          {props.toolbar ?? (
            <>
              {props.toolbarTitle ?? (
                <ToolbarTitle>
                  <strong>
                    {state.view === 'chat' || focusMode
                      ? props.name
                      : t(`workspace:view.${state.view}`)}
                  </strong>
                  {(state.view === 'chat' || focusMode) && <small>{props.status}</small>}
                </ToolbarTitle>
              )}
              <Capsule>
                <IconButton
                  label={t('workspace:search')}
                  onClick={() => window.dispatchEvent(new Event('yuki:search'))}
                >
                  <Search size={16} />
                </IconButton>
                <IconButton
                  label={t('workspace:inspector')}
                  data-toggle="inspector"
                  aria-expanded={inspector || focusMode}
                  onClick={toggleInspector}
                >
                  <PanelRight size={16} />
                </IconButton>
              </Capsule>
            </>
          )}
          <UpdateReadyButton />
          <ApplicationMenu
            platform={props.platform}
            className={props.toolbar ? styles.toolbarMenu : ''}
          />
        </header>
        <div className={styles.content} data-region="content" tabIndex={-1}>
          {props.children}
        </div>
      </section>
      {showInspector && (
        <>
          {!focusMode && layout.inspector > 0 && (
            <Splitter
              aria-label={t('workspace:resizeInspector')}
              edge="left"
              value={layout.inspector}
              min={320}
              max={Math.min(560, width - layout.sidebar - centerColumnMinimum)}
              onChange={(value) => state.setWidth('inspectorWidth', value)}
              onReset={() => state.setWidth('inspectorWidth', null)}
              style={{ gridColumn: 4, gridRow: 1 }}
            />
          )}
          <aside
            ref={inspectorRef}
            style={{ gridColumn: focusMode || detailLayer ? 3 : 5, gridRow: 1 }}
            data-region="inspector"
            aria-label={t('workspace:inspector')}
            inert={!inspector && !focusMode}
            className={`${styles.inspector} ${detailLayer ? styles.detailPage : ''}`}
          >
            <header className={styles.inspectorHeader} ref={detailHeader}>
              {detailLayer && (
                <Capsule>
                  <Button
                    variant="plain"
                    aria-label={t('workspace:closeInspector')}
                    onClick={closeInspector}
                  >
                    <ArrowLeft size={16} />
                    {t('common:action.back')}
                  </Button>
                </Capsule>
              )}
              {props.inspectorTitle ? (
                <strong>{props.inspectorTitle}</strong>
              ) : (
                <Segmented
                  label={t('workspace:inspectorContent')}
                  items={inspectorTabs}
                  value={selectedTab}
                  onChange={(inspectorTab) => state.patch({ inspectorTab })}
                />
              )}
              {!detailLayer && (
                <Capsule>
                  <IconButton
                    label={
                      focusMode ? t('workspace:restoreLayout') : t('workspace:expandInspector')
                    }
                    onClick={() => state.toggle('focusMode')}
                  >
                    {focusMode ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                  </IconButton>
                  <IconButton label={t('workspace:closeInspector')} onClick={closeInspector}>
                    <X size={16} />
                  </IconButton>
                </Capsule>
              )}
            </header>
            <div
              className={styles.inspectorBody}
              role="tabpanel"
              aria-label={
                props.inspectorTitle ??
                inspectorTabs.find((tab) => tab.value === selectedTab)?.label
              }
            >
              {props.inspector}
            </div>
          </aside>
        </>
      )}
    </div>
  )
}

// The backdrop the conversation shows (App.tsx sets it on the root).
export function useBackdrop() {
  const read = () => document.documentElement.dataset.backdrop
  const [backdrop, setBackdrop] = useState(read)
  useEffect(() => {
    const observer = new MutationObserver(() => setBackdrop(read()))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-backdrop'],
    })
    return () => observer.disconnect()
  }, [])
  return backdrop
}

/** The toolbar's title: over a picture of one's own it sits on a capsule of the Dock's glass. */
function ToolbarTitle({ children }: { children: ReactNode }) {
  const custom = useBackdrop() === 'custom'
  const glass = useGlass<HTMLSpanElement>({ role: 'bar' }, custom)
  return (
    <span
      ref={glass.ref}
      data-glass={custom ? 'toolbar' : undefined}
      className={styles.toolbarTitle}
    >
      {children}
    </span>
  )
}
