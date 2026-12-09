import type { Locator } from '@playwright/test'

/*
 * What a glass's filter is made of (meniscus-glass: materials.ts, the macOS Dock's glass): its blur, its
 * bends, its colour, and its rim's added levels, read off the map (held in alpha as 128 + levels)
 * at the top's outermost pixel and 3pt in. A bend is one map's: meniscus-glass 0.2.2 works each
 * out in four strips, one along each side (chain.ts, docs/design.md §1), so the bends are counted
 * by the maps they read (`in2`).
 */
export interface DockGlass {
  backdrop: string
  blur: string | null
  bends: number
  /** The gain the colour's distance from grey is raised by, or null with no filter of its own. */
  gain: number | null
  /** The rim's levels added after its mix (levels), or null where there is none. */
  rim: { added: boolean; edge: number; inside: number } | null
  tint: string
}

export function dockGlass(pane: Locator): Promise<DockGlass> {
  return pane.evaluate(async (element) => {
    const style = getComputedStyle(element),
      backdrop = style.backdropFilter
    const id = backdrop.match(/url\("?#(meniscus-glass-[^")]+)/)?.[1]
    const filter = id ? document.getElementById(id) : null
    const composite = filter?.querySelector('feComposite[in="rimGrey"]')
    let rim: DockGlass['rim'] = null
    if (filter && composite) {
      // The piece along the top: from the start of the glass across, the widest at y 0.
      const piece = [...filter.querySelectorAll('feImage')]
        .filter((node) => node.getAttribute('result')?.startsWith('bevel-'))
        .filter((node) => Number(node.getAttribute('y')) === 0)
        .sort((a, b) => Number(b.getAttribute('width')) - Number(a.getAttribute('width')))[0]!
      const image = new Image()
      image.src = piece.getAttribute('href')!
      await image.decode()
      const canvas = new OffscreenCanvas(image.width, image.height),
        context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const scale = image.height / Number(piece.getAttribute('height'))
      const at = (depth: number) =>
        context.getImageData(Math.floor(image.width / 2), Math.floor(depth * scale), 1, 1)
          .data[3]! - 128
      rim = {
        added: composite.getAttribute('result') === 'added',
        edge: at(0.25),
        inside: at(3),
      }
    }
    return {
      backdrop,
      blur: backdrop.match(/blur\(([\d.]+px)\)/)?.[1] ?? null,
      bends: new Set(
        [...(filter?.querySelectorAll('feDisplacementMap') ?? [])].map((node) =>
          node.getAttribute('in2'),
        ),
      ).size,
      gain: filter ? Number(filter.querySelector('[result="toned"]')!.getAttribute('k3')) : null,
      rim,
      tint: style.backgroundColor,
    }
  })
}

/** The rim's levels at points of the glass (CSS pixels from its top left), read off its map. */
export function rimAt(pane: Locator, points: [number, number][]): Promise<number[]> {
  return pane.evaluate(async (element, points) => {
    const id = getComputedStyle(element).backdropFilter.match(
      /url\("?#(meniscus-glass-[^")]+)/,
    )![1]!
    const pieces = [...document.getElementById(id)!.querySelectorAll('feImage')].filter((node) =>
      node.getAttribute('result')!.startsWith('bevel-'),
    )
    return Promise.all(
      points.map(async ([x, y]) => {
        const piece = pieces.find((node) => {
          const [px, py, pw, ph] = ['x', 'y', 'width', 'height'].map((key) =>
            Number(node.getAttribute(key)),
          )
          return x >= px! && x < px! + pw! && y >= py! && y < py! + ph!
        })!
        const [px, py, pw, ph] = ['x', 'y', 'width', 'height'].map((key) =>
          Number(piece.getAttribute(key)),
        )
        const image = new Image()
        image.src = piece.getAttribute('href')!
        await image.decode()
        const canvas = new OffscreenCanvas(image.width, image.height),
          context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        const alpha = context.getImageData(
          Math.min(image.width - 1, Math.floor(((x - px!) / pw!) * image.width)),
          Math.min(image.height - 1, Math.floor(((y - py!) / ph!) * image.height)),
          1,
          1,
        ).data[3]!
        return alpha - 128
      }),
    )
  }, points)
}

/**
 * Where a glass's filter lies: on the element itself, or on the plate meniscus-glass lays it on
 * where the element's own backdrop filter cannot carry it (plate.ts: a held thumb's `ios.lens`,
 * moved by the thumb's transform), anchored to the element or within it.
 */
export async function glassOf(element: Locator): Promise<Locator> {
  const mark = await element.evaluate((node) => {
    const name = (node as HTMLElement).style.getPropertyValue('anchor-name')
    const plate = name
      ? [...document.querySelectorAll<HTMLElement>('[data-glass-plate]')].find(
          (candidate) => candidate.style.getPropertyValue('position-anchor') === name,
        )
      : node.querySelector<HTMLElement>(':scope > [data-glass-plate]')
    if (!plate) return null
    plate.dataset.plateOf = name || 'inside'
    return plate.dataset.plateOf
  })
  return mark ? element.page().locator(`[data-plate-of="${mark}"]`) : element
}

/**
 * The blur of a pane that carries text (meniscus-glass: materials.ts, `macos.pane`: the sidebar and the composer): Apple's
 * clear glass at its size, min(20, 0.24 × its short side) pt, to the half
 * point. Small controls keep the Dock's 2pt.
 */
export const paneBlur = (width: number, height: number) =>
  `${Math.round(2 * Math.min(20, 0.24 * Math.min(width, height))) / 2}px`
/** The glass that is blurred by its size (`data-glass`). */
export const sizedGlass = ['sidebar', 'field', 'sheet']
