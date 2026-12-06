import { installGlassFilters, type AttachOptions } from 'meniscus-glass'
import { useGlass as useLiquidGlass } from 'meniscus-glass/react'

// The seal and the Dock's colour for glass with no filter of its own (selects, a segmented
// control's thumb at rest) are on the page from the start, as the stylesheets name them.
installGlassFilters()

/*
 * The app's glass, each part given its lens (meniscus-glass: lens.ts):
 *   pane: the Dock's, for the sidebar, toolbars, the composer, cards, sheets and every button;
 *   lens: a control held under the finger (a switch's and a segmented control's thumb);
 *   slider: a held slider's thumb.
 * The sidebar and the composer carry text and are blurred and lit by their short side; the send
 * button keeps the Dock's own rim width, which reads as natural on it (the owner's choice); a
 * button inside other glass is drawn on that glass (Controls.module.css gives it a quiet fill).
 */
const kinds = {
  sidebar: { lens: 'pane', sized: true },
  toolbar: { lens: 'pane' },
  composer: { lens: 'pane', sized: true },
  card: { lens: 'pane' },
  sheet: { lens: 'pane' },
  send: { lens: 'pane', dockRim: true },
  control: { lens: 'pane', drawnOnGlass: true },
  slider: { lens: 'slider' },
  toggle: { lens: 'lens' },
  segment: { lens: 'lens' },
} as const satisfies Record<string, AttachOptions>
export type GlassKind = keyof typeof kinds

/**
 * Samples only the backdrop; foreground text remains on the original surface. A glass whose size
 * changes all the time (a held slider's thumb) can be given the size its maps are made for, once;
 * they stretch with it.
 */
export const useGlass = <T extends HTMLElement>(
  kind: GlassKind,
  dynamic = false,
  enabled = true,
  made?: { width: number; height: number; radius: number },
) => useLiquidGlass<T>({ ...kinds[kind], dynamic, made }, enabled)
