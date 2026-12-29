import { useEffect, useImperativeHandle, useState, type Ref } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { File, MessageCircle, BriefcaseBusiness, Command } from 'lucide-react'
import { Palette } from 'meniscus-glass/react'
import { loadedItems, type LoadedItem } from '../state/loaded'
import styles from './CommandPalette.module.css'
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
  const needle = text.trim().toLocaleLowerCase()
  const visible = needle
    ? items.filter((item) => `${item.title}\n${item.detail}`.toLocaleLowerCase().includes(needle))
    : items
  const results = kinds.flatMap((kind) => {
    const group = t(`workspace:palette.group.${kind}`)
    return visible
      .filter((item) => item.kind === kind)
      .map((item) => ({
        id: item.id,
        label: item.title,
        detail: item.detail,
        icon: icons[kind],
        group,
      }))
  })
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
  const execute = async (item: Item, stage: boolean) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (item.kind === 'command') await item.run(stage)
      else await pick(item, stage)
    } catch (error) {
      setError(error instanceof Error ? error.message : t('workspace:palette.openFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Palette
      modal
      label={t('workspace:palette.label')}
      placeholder={t('workspace:palette.search')}
      query={text}
      onQuery={(value) => {
        setText(value)
        setError('')
      }}
      results={results}
      onSelect={(id, event) =>
        void execute(
          visible.find((item) => item.id === id)!,
          event.metaKey || event.ctrlKey,
        )
      }
      onClose={close}
      empty={t('workspace:palette.empty')}
      input={{ readOnly: busy, 'aria-label': t('workspace:palette.search') }}
      aria-busy={busy}
      className={styles.palette}
    >
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <p className={styles.foot}>{t('workspace:palette.scope')}</p>
    </Palette>
  )
}
