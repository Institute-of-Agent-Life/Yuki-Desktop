import { useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { ArrowUp, Mic, Plus } from 'lucide-react'
import { useGlass } from 'meniscus-glass/react'
import { Button, TextArea } from './Controls'
import styles from '../App.module.css'
import { normalizeMessageText } from '../../shared/message'
import { unwrap } from '../queries/client'
import { useTranslation } from '../i18n'

/** Pasted text past either limit becomes a Markdown attachment instead of filling the field. */
export const pastedTextLimit = { characters: 4000, lines: 80 }
const pastesAsFile = (text: string) =>
  [...text].length > pastedTextLimit.characters || text.split('\n').length > pastedTextLimit.lines

/*
 * The composer is the field's glass (TextArea): what is drafted (attachments, quotes, a recording)
 * lies on it above the text, the buttons at its start and end, an error under them.
 */
export function Composer({
  name,
  platform,
  draft,
  onDraft,
  onSubmit,
  onAttach,
  onPasteFiles,
  onPasteText,
  onRecord,
  commandEnter = false,
  hasContent = false,
  blocked = false,
  children,
}: {
  name: string
  platform: string
  draft: string
  onDraft(value: string): void
  onSubmit(): Promise<void>
  onAttach?: () => void
  onPasteFiles?: (files: File[]) => void
  onPasteText?: (text: string) => void
  onRecord?: () => void
  commandEnter?: boolean
  hasContent?: boolean
  blocked?: boolean
  children?: ReactNode
}) {
  const { t } = useTranslation(['conversation'])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const feedbackId = useId()
  const shortcutId = `${feedbackId}-shortcut`
  const shortcut = t(
    platform === 'darwin'
      ? commandEnter
        ? 'conversation:composer.shortcut.macCommand'
        : 'conversation:composer.shortcut.mac'
      : commandEnter
        ? 'conversation:composer.shortcut.command'
        : 'conversation:composer.shortcut.enter',
  )
  const submit = async () => {
    if (sending || blocked || (!normalizeMessageText(draft) && !hasContent)) return
    setSending(true)
    setError('')
    try {
      await onSubmit()
    } catch {
      setError(t('conversation:composer.notSent'))
    } finally {
      setSending(false)
    }
  }
  return (
    <div className={styles.composer} data-region="composer">
      <TextArea
        role="field"
        size="large"
        className={styles.field}
        start={
          <>
            <div className={styles.composerExtras}>{children}</div>
            <Button
              kind="round"
              variant="plain"
              className={styles.tool}
              aria-label={t('conversation:composer.attach')}
              title={t('conversation:composer.attach')}
              disabled={!onAttach}
              onClick={onAttach}
            >
              <Plus size={18} />
            </Button>
            <Button
              kind="round"
              variant="plain"
              className={styles.tool}
              aria-label={t('conversation:composer.voice')}
              title={t('conversation:composer.voice')}
              disabled={!onRecord}
              onClick={onRecord}
            >
              <Mic size={18} />
            </Button>
          </>
        }
        end={
          <>
            <small id={shortcutId} title={shortcut} className={styles.shortcut}>
              {shortcut}
            </small>
            <Button
              kind="round"
              variant="plain"
              aria-label={t('conversation:composer.send')}
              title={t('conversation:composer.send')}
              className={styles.send}
              data-send=""
              loading={sending}
              disabled={blocked || (!normalizeMessageText(draft) && !hasContent)}
              onClick={() => void submit()}
            >
              <ArrowUp size={18} />
            </Button>
            <p className={styles.composerError} id={feedbackId} aria-live="polite">
              {error}
            </p>
          </>
        }
        aria-label={t('conversation:composer.prompt', { name })}
        aria-describedby={error ? feedbackId : shortcutId}
        aria-invalid={!!error}
        placeholder={t('conversation:composer.placeholder', { name })}
        value={draft}
        onChange={(event) => {
          setError('')
          onDraft(event.target.value)
        }}
        onPaste={(event) => {
          const { files, types } = event.clipboardData
          // Files and pictures attach (a screenshot is a file without a path; some sources expose none).
          if (onPasteFiles && (files.length || !types.length)) {
            event.preventDefault()
            onPasteFiles([...files])
            return
          }
          const text = event.clipboardData.getData('text/plain')
          if (onPasteText && pastesAsFile(text)) {
            event.preventDefault()
            onPasteText(text)
          }
        }}
        onKeyDown={(event) => {
          // ⌘⇧V / Ctrl+Shift+V always pastes the clipboard's text as it is, however long.
          if (
            (platform === 'darwin' ? event.metaKey : event.ctrlKey) &&
            event.shiftKey &&
            event.key.toLowerCase() === 'v'
          ) {
            event.preventDefault()
            void window.yuki.client
              .paste()
              .then(unwrap)
              .then((text) => document.execCommand('insertText', false, text))
            return
          }
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.nativeEvent.keyCode !== 229 &&
            (!commandEnter || event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault()
            if (!event.repeat) void submit()
          }
        }}
      />
      <SendGlass busy={sending} />
    </div>
  )
}

/*
 * The send button's glass: a circle of the Dock's glass with its own lens and rim, over the
 * field's. It lies beside the field, over the button, not inside it: a backdrop filter sees only
 * what lies within the nearest glass around it, and inside the field's that is nothing (the
 * field's own glass is its backdrop, not its content). The button beneath takes the pointer and
 * the keyboard; this follows its place in the composer, its press and whether there is something
 * to send, and draws its arrow, or while sending the button's spinner.
 */
function SendGlass({ busy }: { busy: boolean }) {
  // A control, drawn with the Dock's own rim width rather than a control's thinner one: it reads
  // as natural on the send button (the owner's choice).
  const glass = useGlass<HTMLSpanElement>({ role: 'control', material: 'macos.dock' })
  useLayoutEffect(() => {
    const circle = glass.ref.current!,
      host = circle.parentElement!
    const button = host.querySelector<HTMLElement>('[data-send]')!
    const place = () => {
      let left = 0,
        top = 0
      for (let node: HTMLElement | null = button; node && node !== host;) {
        left += node.offsetLeft
        top += node.offsetTop
        node = node.offsetParent as HTMLElement | null
      }
      circle.style.left = `${left}px`
      circle.style.top = `${top}px`
      circle.style.width = `${button.offsetWidth}px`
      circle.style.height = `${button.offsetHeight}px`
      circle.style.scale = button.style.scale
      circle.style.translate = button.style.translate
      circle.dataset.active = String(!button.matches(':disabled') || button.dataset.held === 'true')
    }
    const sizes = new ResizeObserver(place),
      changes = new MutationObserver(place)
    sizes.observe(host)
    sizes.observe(button)
    changes.observe(button, {
      attributes: true,
      attributeFilter: ['disabled', 'data-held', 'style', 'aria-busy'],
    })
    place()
    return () => {
      sizes.disconnect()
      changes.disconnect()
    }
  })
  return (
    <span ref={glass.ref} data-glass="send" className={styles.sendGlass} aria-hidden="true">
      {busy ? <span className="meniscus-glass-spinner" /> : <ArrowUp size={18} />}
    </span>
  )
}
