import { category } from '../fixtures/navigation'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { pairUI, yukiFixture } from '../fixtures/backend'
import { throughGlass } from '../fixtures/frost'
import { picture } from '../fixtures/pictures'

/*
 * Controls are glass, not flat coats (macOS 26): over a picture of one's own, on every page and in
 * every popup, light and dark, a control shows what lies behind it. Fails when a button of any
 * kind, a select, the chosen segment of a segmented control or any other control has an opaque,
 * even fill: with its ink hidden its face is flat (a spread of a level or less) where what lies
 * behind it there (measured with it hidden) varies (a spread of at least 12 levels: the small
 * glass's lens and blur can smooth a spread of 6–8 down to 1–3); or, over what varies little
 * (content's frost), its face is flat and 60 levels or more both from what lies behind (a control
 * with no fill of its own shows that) and from the tone the Mac's button glass takes over it
 * (meniscus-glass 0.2.0's, fitted to macOS 27 in scripts/native-ab: light 139.7 + 0.44·Y, dark
 * 76.9 + 0.473·Y, which lifts a dark frost 80 levels and more; a tint laid through it moves it at
 * most about 45). The selected row of a sidebar is held to the same, and is meniscus-glass 0.2.2's
 * neutral fill on the sidebar's glass (the look chosen for the Mac, docs/controls.md:
 * `--fill-selected-neutral`, black at 0.25 in the light and white at 0.25 in the dark, as distinct
 * as iOS's list selection over a host's picture; its label semibold): it fails when its fill or
 * weight is another, or when what lies behind it is not moved that share of the way toward black
 * or white (within 40%: read through the window's screenshot).
 * A toggle's knob is the system's own white and is not counted. Where the window is opaque (no
 * picture is shown) the scan does not apply. Without GPU compositing a frosted content row itself
 * is an opaque fill. Controls over that row are still checked wherever the background varies.
 */
const evidence: Record<string, unknown> = {}
test.afterAll(async () => {
  await writeFile(
    test.info().outputPath('glass-controls.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
})

const controls =
  'button:not([role="switch"]), [role="button"], select, [role="tab"][aria-selected="true"], [role="radio"][aria-checked="true"], [data-glass="segment"]'

/** The controls in sight whose face is an even coat over a backdrop that varies. */
async function coats(page: Page, name: string, theme: 'light' | 'dark') {
  await page.waitForTimeout(700)
  const found = await page.evaluate((selector) => {
    const list = [...document.querySelectorAll<HTMLElement>(selector)].filter((node) => {
      if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
      if (node.closest('[inert], [aria-hidden="true"]:not([data-glass])')) return false
      const r = node.getBoundingClientRect()
      return (
        r.width >= 16 &&
        r.height >= 14 &&
        r.x >= 0 &&
        r.y >= 0 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).includes(node)
      )
    })
    return list.map((node, index) => {
      node.dataset.scan = String(index)
      const r = node.getBoundingClientRect(),
        radius = Math.min(parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0, r.height / 2)
      return {
        index,
        current: node.matches('nav [aria-current="page"]'),
        fill: getComputedStyle(node).backgroundColor,
        weight: getComputedStyle(node).fontWeight,
        isFrost: node.matches(
          '[data-frost], [data-frost-children] > :not([data-frost-children], [data-glass], dialog, [popover])',
        ),
        fallbackFrost:
          document.documentElement.dataset.gpuCompositing === 'false' &&
          !!node.closest(
            '[data-frost], [data-frost-children] > :not([data-frost-children], [data-glass], dialog, [popover])',
          ),
        label: (node.getAttribute('aria-label') ?? node.textContent ?? node.tagName)
          .trim()
          .slice(0, 30),
        tag: node.tagName.toLowerCase(),
        className: String(node.className).slice(0, 80),
        box: {
          x: r.x + Math.max(3, radius),
          y: r.y + 3,
          w: r.width - 2 * Math.max(3, radius),
          h: r.height - 6,
        },
      }
    })
  }, controls)
  const shot = async (css: string) => {
    const style = await page.addStyleTag({ content: css })
    await page.waitForTimeout(150)
    const png = (await page.screenshot({ animations: 'disabled', caret: 'hide' })).toString(
      'base64',
    )
    await style.evaluate((node) => (node as HTMLElement).remove())
    return png
  }
  const ink =
    '* { color: transparent !important; text-shadow: none !important; caret-color: transparent !important; -webkit-text-fill-color: transparent !important } svg, img, [role="img"] { visibility: hidden !important }'
  // A work card's software fallback is a uniform fill. Give that substrate a pattern
  // in both measurements so a translucent tint and an opaque coat are distinguishable.
  const probe =
    ink +
    ` :root[data-gpu-compositing='false'] [data-surface='work-card'] {
    background-image: repeating-linear-gradient(45deg, #888 0 8px, #bbb 8px 16px) !important;
  }`
  const face = await shot(probe),
    behind = await shot(`${probe} [data-scan] { visibility: hidden !important }`)
  const result = await page.evaluate(
    async ({ face, behind, found }) => {
      const read = async (data: string) => {
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        )
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
        context.drawImage(image, 0, 0)
        return {
          data: context.getImageData(0, 0, image.width, image.height).data,
          width: image.width,
          height: image.height,
        }
      }
      const [a, b] = [await read(face), await read(behind)]
      if (a.width !== b.width || a.height !== b.height)
        throw new Error(
          `Viewport changed between screenshots: ${a.width}×${a.height} to ${b.width}×${b.height}`,
        )
      const scale = a.width / innerWidth
      const spread = (image: typeof a, box: (typeof found)[number]['box']) => {
        const values: number[] = []
        for (let y = Math.ceil(box.y * scale); y < (box.y + box.h) * scale; y++)
          for (let x = Math.ceil(box.x * scale); x < (box.x + box.w) * scale; x++) {
            const k = (y * image.width + x) * 4
            values.push(
              0.2126 * image.data[k]! + 0.7152 * image.data[k + 1]! + 0.0722 * image.data[k + 2]!,
            )
          }
        if (values.length < 8) return undefined
        values.sort((p, q) => p - q)
        // The spread between the 5th and 95th percentile (a coat's edge pixels do not count), and
        // the mean.
        return {
          spread:
            values[Math.floor(values.length * 0.95)]! - values[Math.floor(values.length * 0.05)]!,
          mean: values.reduce((sum, value) => sum + value, 0) / values.length,
        }
      }
      for (const node of document.querySelectorAll<HTMLElement>('[data-scan]'))
        delete node.dataset.scan
      return found.flatMap((control) => {
        if (control.box.w < 4 || control.box.h < 4) return []
        const own = spread(a, control.box),
          under = spread(b, control.box)
        if (own === undefined || under === undefined) return []
        return [
          {
            ...control,
            face: Math.round(own.spread),
            behind: Math.round(under.spread),
            shift: Math.round(own.mean - under.mean),
            mean: Math.round(own.mean),
            level: Math.round(under.mean),
          },
        ]
      })
    },
    { face, behind, found },
  )
  // The Mac's button glass over what lies behind it, at level Y: meniscus-glass 0.2.0's tone,
  // fitted to macOS 27 (docs/controls.md, `control`; scripts/native-ab).
  const tone = (level: number) => (theme === 'light' ? 139.7 + 0.44 * level : 76.9 + 0.473 * level)
  const flat = result.filter(
    (control) =>
      control.face <= 1 &&
      (control.fallbackFrost
        ? control.behind >= 12 && !control.isFrost
        : control.behind >= 12 ||
          (Math.abs(control.shift) >= 60 && Math.abs(control.mean - tone(control.level)) >= 60)),
  )
  // A sidebar's selected row: the neutral fill, laid on what lies behind it.
  const [fill, share] =
    theme === 'light' ? ['rgba(0, 0, 0, 0.25)', 0.25] : ['rgba(255, 255, 255, 0.25)', 0.25]
  const toward = (control: (typeof result)[number]) =>
    theme === 'light' ? -control.shift / control.level : control.shift / (255 - control.level)
  const rows = result.filter(
    (control) =>
      control.current &&
      (control.fill !== fill ||
        control.weight !== '600' ||
        Math.abs(toward(control) - share) > share * 0.4),
  )
  evidence[name] = { measured: result.length, controls: result, flat, rows }
  return [
    ...flat.map((control) => `${name}: ${control.tag} "${control.label}" (${control.className})`),
    ...rows.map(
      (control) =>
        `${name}: the selected row "${control.label}" is not the neutral fill (${control.fill}, ${control.weight}, ${toward(control).toFixed(3)})`,
    ),
  ]
}

async function nav(page: Page, label: string | RegExp) {
  if (await page.locator('#settings-panel').count())
    await page.getByRole('button', { name: '返回', exact: true }).click()
  const toggle = page.locator('[data-region="toolbar"] [aria-controls]')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  await page
    .locator('[data-region="sidebar"]')
    .getByText(label, { exact: typeof label === 'string' })
    .first()
    .click()
}
async function settings(page: Page, tab: string) {
  if (!(await page.locator('#settings-panel').count())) await page.keyboard.press('ControlOrMeta+,')
  await category(page, tab).click()
  // A first release check or a background refresh can move the cards below it between shots.
  // The bundled release also offers the guide when GitHub is offline.
  if (tab === '連線') {
    const update = page.locator('[data-server-update]')
    await expect(update.getByRole('button', { name: '升級指南', exact: true })).toBeVisible()
    await expect(update.getByRole('button', { name: '檢查更新', exact: true })).toBeEnabled()
  }
  // The unpaired Connector's form moves the troubleshooting card when its IPC reply arrives.
  if (tab === '這台電腦')
    await expect(page.getByRole('button', { name: '連接這台電腦', exact: true })).toBeVisible()
}

async function choose(app: ElectronApplication, page: Page) {
  const path = test.info().outputPath('berries.png')
  await writeFile(path, await picture(page, 'berries'))
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never
  }, path)
  await settings(page, '外觀')
  await page.getByRole('button', { name: '加入圖片…', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'custom')
}

test('every control is glass over a picture of ones own, on every page and popup', async () => {
  test.setTimeout(600000)
  await mkdir(test.info().outputPath(), { recursive: true })
  const rig = await yukiFixture({ character: true, computer: process.platform !== 'win32' }),
    app = await rig.launch('glass-controls')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    for (let i = 0; i < 3; i++) await fetch(`${rig.base}/__test/work`, { method: 'POST' })
    await expect(page.getByText('Desktop reference reply', { exact: true }).first()).toBeVisible()
    await choose(app, page)
    test.skip(!(await throughGlass(page)).glass, 'Without transparency no picture is shown.')
    const flat: string[] = []
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.yuki.preferences({ theme }), theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const scan = async (name: string) => {
        flat.push(...(await coats(page, `${name} ${theme}`, theme)))
        await page.screenshot({ path: test.info().outputPath(`${name}-${theme}.png`) })
      }
      for (const tab of ['一般', '外觀', '通知', '更新', '連線', '平台', '裝置', '這台電腦']) {
        await settings(page, tab)
        await scan(`settings ${tab}`)
      }
      await nav(page, '桌面對話')
      await scan('chat')
      await page.getByRole('button', { name: '搜尋已載入內容', exact: true }).click()
      await scan('search')
      await page.keyboard.press('Escape')
      await nav(page, '工作')
      await scan('works')
      await page
        .locator('[data-region="content"] button')
        .filter({ hasText: 'Desktop reference work' })
        .first()
        .click()
      await scan('work detail')
      const close = page.locator('[data-region="inspector"]').getByLabel('關閉詳情').first()
      if (await close.isVisible()) await close.click()
      await nav(page, '檔案與成果')
      await scan('files')
      await nav(page, '這台電腦')
      await scan('this computer')
      await nav(page, /^關於/)
      await scan('about')
    }
    evidence.flat = flat
    expect(flat).toEqual([])
    success = true
  } finally {
    await app.close()
    await rig.close(success)
  }
})
