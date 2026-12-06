import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { clamp, springs } from 'meniscus-glass'
import { useSprings } from 'meniscus-glass/react'
import styles from './InteractiveControls.module.css'

// The switch, the segmented control and the slider are meniscus-glass's (react/controls.tsx); the
// selection pill that glides between a list's chosen rows is the app's own.
export function SelectionPill({ selected, selector }: { selected: string; selector: string }) {
  const ref = useRef<HTMLSpanElement>(null),
    previous = useRef<Element | undefined>(undefined)
  const { values, wake } = useSprings({ x: 0, y: 0, width: 0, height: 32, opacity: 0 }, (s) => {
    if (!ref.current) return
    Object.assign(ref.current.style, {
      transform: `translate(${s.x.value}px,${s.y.value}px)`,
      width: `${s.width.value}px`,
      height: `${s.height.value}px`,
      opacity: String(clamp(s.opacity.value, 0, 1)),
    })
  })
  const measure = (resize = false) => {
    const item = ref.current?.parentElement?.querySelector<HTMLElement>(selector)
    if (!item) {
      values.opacity.aim(0)
      wake()
      return
    }
    const initial = !previous.current || resize,
      geometry = {
        x: item.offsetLeft,
        y: item.offsetTop,
        width: item.offsetWidth,
        height: item.offsetHeight,
        opacity: 1,
      }
    for (const [name, value] of Object.entries(geometry)) {
      const spring = values[name as keyof typeof values]
      if (initial) spring.snap(value)
      else spring.aim(value, springs.select)
    }
    previous.current = item
    wake()
  }
  useLayoutEffect(() => {
    measure()
  }, [selected])
  useLayoutEffect(() => {
    const host = ref.current?.parentElement
    if (!host) return
    const resize = new ResizeObserver(() => measure(true))
    resize.observe(host)
    const changes = new MutationObserver(() => measure())
    changes.observe(host, {
      attributes: true,
      subtree: true,
      attributeFilter: ['aria-current', 'aria-selected'],
      childList: true,
    })
    return () => {
      resize.disconnect()
      changes.disconnect()
    }
  }, [])
  return (
    <span
      ref={ref}
      className={styles.selection}
      aria-hidden="true"
      style={{ opacity: 0 } as CSSProperties}
    />
  )
}
