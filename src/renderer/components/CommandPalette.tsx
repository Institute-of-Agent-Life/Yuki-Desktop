import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { File, MessageCircle, BriefcaseBusiness, Command } from 'lucide-react'
import { loadedItems, type LoadedItem } from '../state/loaded'
import styles from './CommandPalette.module.css'
import { useGlass } from 'meniscus-glass/react'
import { emerge, withdraw } from 'meniscus-glass'
import { useTranslation } from '../i18n'

export interface PaletteCommand {
  id: string
  title: string
  detail?: string
  run(stage: boolean): Promise<void> | void
}
type Item = LoadedItem | ({ kind: 'command'; at: number; detail: string } & PaletteCommand)
const kinds = ['message', 'work', 'file', 'command'] as const
const icons = {
  message: <MessageCircle size={14} />,
  work: <BriefcaseBusiness size={14} />,
  file: <File size={14} />,
  command: <Command size={14} />,
}
interface PaletteProps {
  character: string
  commands: PaletteCommand[]
  pick(item: LoadedItem, stage: boolean): Promise<void>
}

// Every result remains a named, actionable option. Mount the icon and formatted label only
// for batches approaching the scrollport; a keyboard jump can still target any option by ID.
function ResultBatch({
  count,
  first,
  children,
}: {
  count: number
  first: boolean
  children: (decorate: boolean) => ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(first)
  useLayoutEffect(() => {
    const batch = ref.current!
    if (first) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry!.isIntersecting) {
          setNear(true)
          observer.disconnect()
        }
      },
      { root: batch.closest('[role="listbox"]'), rootMargin: '100% 0px' },
    )
    observer.observe(batch)
    return () => observer.disconnect()
  }, [first])
  return (
    <div
      ref={ref}
      className={styles.batch}
      style={{ containIntrinsicBlockSize: `auto ${count * 36}px` }}
    >
      {children(first || near)}
    </div>
  )
}

// Opening the panel changes only the panel, even over a long conversation.
export function PaletteHost({
  ref,
  ...props
}: PaletteProps & { ref: Ref<(open: boolean) => void> }) {
  const [open, setOpen] = useState(false)
  useImperativeHandle(ref, () => setOpen, [])
  return open ? <CommandPalette {...props} close={() => setOpen(false)} /> : null
}

export function CommandPalette({
  character,
  commands,
  pick,
  close,
}: PaletteProps & { close(): void }) {
  const { t } = useTranslation(['workspace'])
  const { t: itemText } = useTranslation(['conversation'])
  const query = useQueryClient(),
    [cached, setCached] = useState(() => loadedItems(query, character, itemText))
  const [text, setText] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const items: Item[] = [
    ...cached,
    ...commands.map((command) => ({
      ...command,
      kind: 'command' as const,
      detail: command.detail ?? '',
      at: 0,
    })),
  ]
  const filter = (value: string) => {
    const needle = value.trim().toLocaleLowerCase()
    return needle
      ? items.filter((item) => `${item.title}\n${item.detail}`.toLocaleLowerCase().includes(needle))
      : items
  }
  const visible = filter(text),
    grouped = kinds.flatMap((kind) => visible.filter((item) => item.kind === kind))
  const [selected, setSelected] = useState<string | null>(() => grouped[0]?.id ?? null)
  const active = grouped.findIndex((item) => item.id === selected),
    ref = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null),
    prefix = useId(),
    live = useRef(true)
  useEffect(
    () =>
      query.getQueryCache().subscribe((event) => {
        if (
          ['updated', 'removed', 'added'].includes(event.type) &&
          event.query.queryKey[0] === character
        )
          setCached(loadedItems(query, character, itemText))
      }),
    [query, character, itemText],
  )
  // A layout effect, so the closing pane is still in the document when it shrinks away; declared
  // before the glass, so it withdraws before its glass is taken down.
  useLayoutEffect(() => {
    live.current = true
    const previous = document.activeElement
    ref.current!.showModal()
    emerge(ref.current!)
    input.current?.focus()
    return () => {
      live.current = false
      if (ref.current) withdraw(ref.current)
      ref.current?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  const glass = useGlass<HTMLDialogElement>({ role: 'palette' })
  useEffect(() => {
    if (active >= 0)
      document.getElementById(`${prefix}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, prefix])
  const execute = async (item: Item | undefined, stage: boolean) => {
    if (busy) return
    if (!item) {
      setError(t('workspace:palette.stale'))
      return
    }
    setBusy(true)
    setError('')
    try {
      if (item.kind === 'command') await item.run(stage)
      else await pick(item, stage)
    } catch (error) {
      if (live.current)
        setError(error instanceof Error ? error.message : t('workspace:palette.openFailed'))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  return (
    <dialog
      ref={(node) => {
        ref.current = node
        glass.ref.current = node
      }}
      data-glass="sheet"
      className={styles.palette}
      aria-label={t('workspace:palette.label')}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect()
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            close()
        }
      }}
    >
      <div className={styles.body}>
        <input
          ref={input}
          className={styles.input}
          role="combobox"
          aria-label={t('workspace:palette.search')}
          placeholder={t('workspace:palette.search')}
          aria-expanded="true"
          aria-controls={`${prefix}-results`}
          aria-activedescendant={active >= 0 ? `${prefix}-${active}` : undefined}
          value={text}
          readOnly={busy}
          onChange={(event) => {
            const value = event.target.value
            setText(value)
            setError('')
            const result = filter(value)
            const first = kinds.flatMap((kind) => result.filter((item) => item.kind === kind))[0]
            setSelected(first?.id ?? null)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (busy) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void execute(grouped[active], event.metaKey || event.ctrlKey)
            } else if (['ArrowUp', 'ArrowDown'].includes(event.key) && grouped.length) {
              event.preventDefault()
              const next =
                active < 0
                  ? event.key === 'ArrowDown'
                    ? 0
                    : grouped.length - 1
                  : (active + (event.key === 'ArrowDown' ? 1 : grouped.length - 1)) % grouped.length
              setSelected(grouped[next]!.id)
              setError('')
            }
          }}
        />
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div
          className={styles.results}
          id={`${prefix}-results`}
          role="listbox"
          aria-label={t('workspace:palette.results')}
          aria-busy={busy}
        >
          {!grouped.length && <p className={styles.empty}>{t('workspace:palette.empty')}</p>}
          {kinds.map((kind) => {
            const rows = grouped.filter((item) => item.kind === kind)
            const offset = grouped.indexOf(rows[0]!)
            return (
              rows.length > 0 && (
                <div role="group" aria-labelledby={`${prefix}-group-${kind}`} key={kind}>
                  <h3 className={styles.group} id={`${prefix}-group-${kind}`}>
                    {t(`workspace:palette.group.${kind}`)}
                  </h3>
                  {Array.from({ length: Math.ceil(rows.length / 16) }, (_, block) => {
                    const start = block * 16
                    const batch = rows.slice(start, start + 16)
                    return (
                      <ResultBatch
                        key={batch[0]!.id}
                        count={batch.length}
                        first={offset + start < 32}
                      >
                        {(decorate) =>
                          batch.map((item, localIndex) => {
                            const index = offset + start + localIndex
                            return (
                              <button
                                key={item.id}
                                data-item-id={item.id}
                                id={`${prefix}-${index}`}
                                className={styles.item}
                                role="option"
                                aria-selected={item.id === selected}
                                tabIndex={-1}
                                disabled={busy}
                                onMouseDown={(event) => event.preventDefault()}
                                onMouseMove={() => setSelected(item.id)}
                                onClick={(event) =>
                                  void execute(item, event.metaKey || event.ctrlKey)
                                }
                              >
                                {decorate && icons[kind]}
                                {decorate ? (
                                  <span className={styles.label}>
                                    <span className={styles.title}>{item.title}</span>
                                    {item.detail && (
                                      <span className={styles.detail}>{item.detail}</span>
                                    )}
                                  </span>
                                ) : (
                                  [item.title, item.detail].filter(Boolean).join(' ')
                                )}
                                {item.id === selected && <kbd aria-hidden="true">Enter</kbd>}
                              </button>
                            )
                          })
                        }
                      </ResultBatch>
                    )
                  })}
                </div>
              )
            )
          })}
        </div>
        <p className={styles.foot}>{t('workspace:palette.scope')}</p>
      </div>
    </dialog>
  )
}
