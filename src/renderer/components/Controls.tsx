import { installGlassFilters } from 'meniscus-glass'
import {
  Banner as GlassBanner,
  Button,
  EmptyState as GlassEmptyState,
  Glass,
  Sheet as GlassSheet,
  SheetBody,
  SheetFooter,
  SheetHeader,
} from 'meniscus-glass/react'
import { useSessionActive } from '../state/workspace'
import {
  useState,
  type ComponentProps,
  type CSSProperties,
  type DialogHTMLAttributes,
  type ReactNode,
} from 'react'
import { Snowflake } from 'lucide-react'
import styles from './Controls.module.css'
import { useTranslation } from '../i18n'

// The seal and the Dock's colour for glass with no filter of its own (selects, a segmented
// control's thumb at rest) are on the page from the start, as the stylesheets name them.
installGlassFilters()

/*
 * The app's controls are meniscus-glass's (meniscus-glass/react), on the Mac's platform (its
 * default): what is here only names them in the app's words.
 */
export {
  Button,
  Checkbox,
  Disclosure,
  Segmented,
  Select,
  SettingsGroup,
  SettingsRow,
  Slider,
  TextArea,
  TextField,
  Toggle,
  Tooltip,
} from 'meniscus-glass/react'

export type Status = 'running' | 'waiting' | 'done' | 'failed' | 'unknown' | 'offline'
const statusStyle = (status: Status) => ({ '--status': `var(--status-${status})` }) as CSSProperties

export function Spinner() {
  const { t } = useTranslation(['common'])
  return <span className="meniscus-glass-spinner" aria-label={t('common:loading')} role="status" />
}
/**
 * A refresh the person asked for: busy until its own reads settle. Reads in the background (a
 * server hint, the window regaining focus) never touch the button and keep the data shown.
 */
export function useRefreshing() {
  const [refreshing, setRefreshing] = useState(false)
  const refresh = (...reads: Promise<unknown>[]) => {
    setRefreshing(true)
    void Promise.allSettled(reads).then(() => setRefreshing(false))
  }
  return [refreshing, refresh] as const
}
/**
 * A button that shows only an icon, named: a toolbar's, with no glass of its own (on a capsule it
 * is drawn on the capsule's; on frost or a page, it is the icon alone), in the quieter ink.
 * `borderless` is AppKit's inline button, as a message's actions are.
 */
export function IconButton({
  label,
  variant = 'plain',
  className = '',
  ...props
}: Omit<ComponentProps<typeof Button>, 'kind' | 'variant' | 'aria-label' | 'title'> & {
  label: string
  variant?: 'plain' | 'borderless'
}) {
  return (
    <Button
      {...props}
      kind="toolbar"
      variant={variant}
      className={`${styles.icon} ${className}`}
      aria-label={label}
      title={label}
    />
  )
}
export function Avatar({
  name,
  size = 36,
  src,
  loading = false,
  accent,
}: {
  name: string
  size?: number
  src?: string | null
  loading?: boolean
  accent?: { light: string; dark: string }
}) {
  return (
    <span
      className={`${styles.avatar} ${src ? styles.photo : ''}`}
      style={
        {
          width: size,
          height: size,
          fontSize: size * 0.42,
          '--avatar-accent-light': accent?.light,
          '--avatar-accent-dark': accent?.dark,
        } as React.CSSProperties
      }
      aria-label={name}
      role="img"
      aria-busy={loading}
    >
      {src ? (
        <img key={src} src={src} alt="" />
      ) : (
        [
          ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name.trim()),
        ][0]?.segment.toLocaleUpperCase()
      )}
      {loading && (
        <span className={styles.avatarLoading}>
          <Spinner />
        </span>
      )}
    </span>
  )
}
export function StatusPill({ status, children }: { status: Status; children: ReactNode }) {
  return (
    <span className={styles.pill} style={statusStyle(status)}>
      <span className={styles.dot} />
      {children}
    </span>
  )
}
/** Toolbar controls sharing one capsule of the `bar` glass; named, a toolbar of its own. */
export function Capsule({
  children,
  className = '',
  label,
}: {
  children: ReactNode
  className?: string
  label?: string
}) {
  return (
    <Glass
      role="bar"
      ariaRole={label ? 'toolbar' : undefined}
      aria-label={label}
      className={`meniscus-glass-group ${styles.capsule} ${className}`}
    >
      {children}
    </Glass>
  )
}
/** A banner in the tone of a status. */
export function Banner({ status = 'offline', children }: { status?: Status; children: ReactNode }) {
  return (
    <GlassBanner
      className={styles.banner}
      style={{ '--banner-tone': `var(--status-${status})` } as CSSProperties}
      data-frost
    >
      {children}
    </GlassBanner>
  )
}
/** An empty view, under the app's snowflake. */
export function EmptyState(props: Omit<ComponentProps<typeof GlassEmptyState>, 'icon'>) {
  return <GlassEmptyState {...props} icon={<Snowflake size={48} />} data-frost />
}
/**
 * A sheet while `open` (and its session is the one shown): its title the heading, `children` its
 * body and `actions` its buttons, the main one last; `width` its widest.
 */
export function Sheet({
  title,
  open,
  onClose,
  children,
  actions,
  width,
  ...dialog
}: Omit<DialogHTMLAttributes<HTMLDialogElement>, 'open' | 'title' | 'role'> & {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  actions?: ReactNode
  width?: number
}) {
  const active = useSessionActive()
  if (!open || !active) return null
  return (
    <GlassSheet
      {...dialog}
      onClose={onClose}
      className={styles.dialog}
      style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}
    >
      <SheetHeader heading={title} />
      <SheetBody>{children}</SheetBody>
      {actions && <SheetFooter>{actions}</SheetFooter>}
    </GlassSheet>
  )
}
