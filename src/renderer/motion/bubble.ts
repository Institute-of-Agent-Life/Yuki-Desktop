import { dropIn, sampleSpring, springs } from 'meniscus-glass'
import './bubble.css'

// Own messages rise from the composer text at `origin`; Yuki's replies grow in place.
// A sticker has no glass to grow: it swells in from its corner on the same spring.
function animateSticker(sticker: HTMLElement, outgoing: boolean) {
  const samples = sampleSpring(springs.bubble),
    last = samples.length - 1
  sticker.animate(
    samples.map(({ value }, index) => ({
      offset: index / last,
      transformOrigin: outgoing ? '100% 100%' : '0 100%',
      transform: `scale(${0.4 + 0.6 * value})`,
      opacity: Math.min(1, 0.2 + 1.6 * value),
    })),
    { duration: (last * 1000) / 60, easing: 'linear' },
  )
}

export function animateBubble(row: Element, outgoing: boolean, origin?: DOMRect) {
  const sticker = row.querySelector<HTMLElement>('[data-sticker]')
  if (sticker) return animateSticker(sticker, outgoing)
  const surface = row.querySelector<HTMLElement>('[data-surface="bubble"]')
  const copy = row.querySelector<HTMLElement>('[data-bubble-copy]')
  if (!surface || !copy || !surface.parentElement) return
  // The drop rises no further than the list's own bottom space, so scrolling never changes.
  const log = row.closest('[role="log"]')
  dropIn(surface, copy, {
    outgoing,
    origin,
    room: (box) =>
      log ? log.getBoundingClientRect().top - log.scrollTop + log.scrollHeight - box.bottom : 0,
  })
}

// The sent words leave the composer upward while their bubble rises from it.
export function releaseDraft(field: HTMLTextAreaElement) {
  const box = field.getBoundingClientRect()
  const style = getComputedStyle(field)
  const words = document.createElement('div')
  words.dataset.draftRelease = field.value
  words.setAttribute('aria-hidden', 'true')
  Object.assign(words.style, {
    position: 'fixed',
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    padding: style.padding,
    font: style.font,
    letterSpacing: style.letterSpacing,
    color: style.color,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    overflow: 'hidden',
    pointerEvents: 'none',
    zIndex: '7',
  })
  document.body.append(words)
  words.scrollTop = field.scrollTop
  const leave = words.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-10px)' }], {
    duration: 180,
    easing: 'cubic-bezier(.3, 0, .2, 1)',
  })
  // The placeholder returns only as the words clear, so the two never overlap.
  field.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], { duration: 260 })
  const remove = () => words.remove()
  void leave.finished.then(remove, remove)
}
