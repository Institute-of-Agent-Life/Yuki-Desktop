import {
  emerge,
  installGlassFilters,
  reducedMotion,
  sampleSpring,
  springs,
  withdraw,
} from 'meniscus-glass'
import { Button as GlassButton, useGlass, usePress } from 'meniscus-glass/react'
import { useSessionActive } from '../state/workspace'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type ClipboardEventHandler,
  type DragEventHandler,
  type KeyboardEventHandler,
} from 'react'
import { Snowflake } from 'lucide-react'
import styles from './Controls.module.css'
import { useTranslation } from '../i18n'

// The seal and the Dock's colour for glass with no filter of its own (selects, a segmented
// control's thumb at rest) are on the page from the start, as the stylesheets name them.
installGlassFilters()

export type Status = 'running' | 'waiting' | 'done' | 'failed' | 'unknown' | 'offline'
const statusStyle = (status: Status) => ({ '--status': `var(--status-${status})` }) as CSSProperties

export function Spinner() {
  const { t } = useTranslation(['common'])
  return <span className={styles.spinner} aria-label={t('common:loading')} role="status" />
}
/**
 * The package's glass button (meniscus-glass: Button, the `control` role, drawn on any glass it
 * lies on), with what the app adds: a primary or destructive tint, AppKit's sizes (regular 24,
 * large 28 and extra large 36) and a busy spinner.
 */
export function Button({
  variant = 'secondary',
  size = 'regular',
  loading = false,
  children,
  className = '',
  'aria-label': label,
  'aria-pressed': pressed,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'role'> & {
  variant?: 'primary' | 'secondary' | 'plain' | 'destructive'
  /** AppKit's sizes: regular 24, large 28 and extra large 36. */
  size?: 'regular' | 'large' | 'xl'
  loading?: boolean
}) {
  const { t } = useTranslation(['common'])
  const [visible, setVisible] = useState(false)
  const busy = useRef<HTMLSpanElement>(null),
    shown = useRef(false)
  useEffect(() => {
    if (!loading) {
      setVisible(false)
      return
    }
    const timer = setTimeout(() => setVisible(true), 300)
    return () => clearTimeout(timer)
  }, [loading])
  // The spinner's place opens and closes on a springy, slightly overshooting curve, so the
  // button swells out from both edges like liquid and settles.
  useLayoutEffect(() => {
    const slot = busy.current
    if (!slot || shown.current === visible) return
    shown.current = visible
    if (reducedMotion()) return
    const samples = sampleSpring(springs.busy),
      last = samples.length - 1
    slot.animate(
      samples.map(({ value }, index) => ({
        offset: index / last,
        '--busy': String(visible ? value : 1 - value),
      })),
      { duration: (last * 1000) / 60, easing: 'linear' },
    )
  }, [visible])
  return (
    <GlassButton
      {...props}
      label={label}
      selected={pressed === undefined ? undefined : pressed === true || pressed === 'true'}
      disabled={props.disabled || loading}
      aria-busy={loading}
      className={`${styles.button} ${styles[variant]} ${size === 'regular' ? '' : styles[size]} ${className}`}
    >
      <span ref={busy} className={styles.busy} data-shown={visible}>
        <span
          className={styles.spinner}
          {...(visible
            ? { role: 'status', 'aria-label': t('common:loading') }
            : { 'aria-hidden': true })}
        />
      </span>
      {children}
    </GlassButton>
  )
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
export function IconButton({
  label,
  children,
  className = '',
  variant = 'plain',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; variant?: 'plain' | 'send' }) {
  const press = usePress<HTMLButtonElement>('compact')
  return (
    <button
      {...props}
      ref={press}
      data-press="icon"
      aria-label={label}
      title={label}
      className={`${styles.icon} ${variant === 'send' ? styles.send : ''} ${className}`}
    >
      {children}
    </button>
  )
}
export function TextField(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${styles.field} ${props.className ?? ''}`} />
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
// Toolbar controls in their own clear glass capsule.
export function Capsule({
  children,
  className = '',
  label,
}: {
  children: ReactNode
  className?: string
  /** Named, the capsule is a toolbar of its own. */
  label?: string
}) {
  const glass = useGlass<HTMLDivElement>({ role: 'bar' })
  return (
    <div
      ref={glass.ref}
      data-glass="toolbar"
      className={`${styles.capsule} ${className}`}
      role={label ? 'toolbar' : undefined}
      aria-label={label}
    >
      {children}
    </div>
  )
}
export function Banner({ status = 'offline', children }: { status?: Status; children: ReactNode }) {
  return (
    <div role="status" className={styles.banner} style={statusStyle(status)} data-frost>
      {children}
    </div>
  )
}
export { Segmented, Slider, Toggle } from 'meniscus-glass/react'
export { SelectionPill } from './InteractiveControls'
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className={styles.empty} data-frost>
      <Snowflake size={48} />
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  )
}
export function Sheet({
  title,
  open,
  onClose,
  children,
  actions,
  width,
  onPaste,
  onDrop,
  onDragOver,
  onKeyDown,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  actions: ReactNode
  width?: number
  onPaste?: ClipboardEventHandler<HTMLDialogElement>
  onDrop?: DragEventHandler<HTMLDialogElement>
  onDragOver?: DragEventHandler<HTMLDialogElement>
  onKeyDown?: KeyboardEventHandler<HTMLDialogElement>
}) {
  const active = useSessionActive()
  const titleId = useId()
  const ref = useRef<HTMLDialogElement>(null)
  // Removed while open, it still withdraws: before its glass is taken down, so the copy keeps it.
  useLayoutEffect(() => {
    const dialog = ref.current!
    return () => {
      if (dialog.open) withdraw(dialog)
    }
  }, [])
  const glass = useGlass<HTMLDialogElement>({ role: 'sheet' })
  // A closing sheet keeps what it showed until it has withdrawn, so its glass shrinks from the
  // size it had, not from what its owner shows once it is closed.
  const shown = useRef({ title, children, actions })
  if (open) shown.current = { title, children, actions }
  const [, settle] = useReducer((count: number) => count + 1, 0)
  const content = open || ref.current?.open ? shown.current : { title, children, actions }
  const previous = useRef<Element | null>(null)
  const requested = useRef(false)
  useEffect(() => {
    if (open && active) {
      if (!requested.current) previous.current = document.activeElement
      requested.current = true
      const opening = ref.current?.open === false
      ref.current?.showModal()
      if (opening) emerge(ref.current!)
    } else {
      const closing = ref.current?.open
      if (!open && active && closing) withdraw(ref.current!)
      ref.current?.close()
      if (closing) settle()
      if (!open) {
        if (requested.current && active && previous.current instanceof HTMLElement)
          previous.current.focus()
        requested.current = false
      }
    }
  }, [open, active])
  return (
    <dialog
      ref={(node) => {
        ref.current = node
        glass.ref.current = node
      }}
      data-glass="sheet"
      className={styles.dialog}
      style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}
      aria-labelledby={titleId}
      onPaste={onPaste}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className={styles.dialogInner}>
        <header className={styles.dialogHeader}>
          <h2 id={titleId}>{content.title}</h2>
        </header>
        <div className={styles.dialogBody}>{content.children}</div>
        <footer className={styles.dialogFooter}>{content.actions}</footer>
      </div>
    </dialog>
  )
}
