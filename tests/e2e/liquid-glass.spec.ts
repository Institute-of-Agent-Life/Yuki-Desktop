import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { dockGlass, glassOf } from '../fixtures/dock-glass'

const regressions = 'http://127.0.0.1:4178/renderer-regressions.html'
const gallery = 'http://127.0.0.1:4178/components.html'
const evidence: Record<string, unknown> = {}

test.afterAll(async () => {
  await writeFile(
    test.info().outputPath('liquid-glass.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
})

// Each pane's glass is its role's material (meniscus-glass: roles.ts, materials.ts, macos.ts):
//   dock: the macOS Dock's (the composer, a floating notice): it bends once, its rim adds 76
//     (dark) or 65 (light) levels at the top's outermost pixel and 7 or 7.5 at 3pt, and it takes
//     the Dock's colour;
//   spotlight: the command palette (`macos.spotlight`, a menu's glass): its rim a table whose
//     top's outermost pixel adds 75.5 (dark) or 68.3 (light); its colour's distance from grey
//     taken 0.88 times (dark) or 0.6 (light), as meniscus-glass refitted a menu's and
//     Spotlight's to macOS 27 (docs/controls.md §4).
const looks = {
  dock: { edge: { dark: 76, light: 65 }, gain: { dark: 1.08, light: 1.2 } },
  spotlight: { edge: { dark: 75.5, light: 68.3 }, gain: { dark: 0.88, light: 0.6 } },
} as const
async function expectLiquidGlass(name: string, pane: Locator, look: keyof typeof looks = 'dock') {
  const theme =
    (await pane.evaluate(() => document.documentElement.dataset.theme)) === 'dark'
      ? 'dark'
      : 'light'
  const { edge, gain } = looks[look]
  // 1: refracting glass.
  await expect(pane).toHaveAttribute('data-refracting', 'true', { timeout: 5000 })
  // A pane growing out of a button is read once it has its own corners.
  await expect.poll(() => pane.evaluate((element) => element.getAnimations().length)).toBe(0)
  const glass = await dockGlass(pane)
  evidence[name] = glass
  expect(glass.backdrop).toMatch(/url\(/)
  expect(glass.bends).toBe(1)
  expect(glass.rim?.added).toBe(true)
  expect(Math.abs(glass.rim!.edge - edge[theme])).toBeLessThanOrEqual(2)
  // Its tail, pressed thinner than the Dock's (dock.ts), adds nothing 3pt in (the Dock's 7–7.5).
  expect(Math.abs(glass.rim!.inside)).toBeLessThanOrEqual(1)
  expect(glass.gain).toBeCloseTo(gain[theme], 2)
}

// 2: transparency off turns every pane into solid material.
async function expectSolid(page: Page, pane: Locator) {
  await page.evaluate(() => (document.documentElement.dataset.opaque = 'true'))
  await expect(pane).not.toHaveAttribute('data-refracting', 'true')
  expect(await pane.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe('none')
  const alpha = await pane.evaluate((element) => {
    const sample = document.createElement('canvas').getContext('2d')!
    sample.fillStyle = getComputedStyle(element).backgroundColor
    sample.fillRect(0, 0, 1, 1)
    return sample.getImageData(0, 0, 1, 1).data[3]! / 255
  })
  expect(alpha).toBe(1)
  await page.evaluate(() => delete document.documentElement.dataset.opaque)
}

test('every floating conversation pane is lit liquid glass', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass`)
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  await page.evaluate(() =>
    (
      window as unknown as { regression: { connection(state: 'online'): void } }
    ).regression.connection('online'),
  )
  const composer = page.locator('[data-region="composer"] > [data-glass="field"]')
  await expectLiquidGlass('composer', composer)
  // Q1 of the 液态玻璃组件统一 task book: bubbles and work cards are content, with no lens: only
  // frosted, by the backdrop blurred once (frosted-bubbles), not a filter of their own.
  for (const content of [
    page.locator('article[data-event-id="34"] [data-surface="bubble"]'),
    page.locator('[data-surface="work-card"]').first(),
  ])
    await expect(content).toHaveCSS('backdrop-filter', 'none')
  await page.screenshot({ path: test.info().outputPath('conversation-light.png') })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await expectLiquidGlass('composer-dark', composer)
  await page.screenshot({ path: test.info().outputPath('conversation-dark.png') })

  await expectSolid(page, composer)
})

test('a conversation from another platform ends in a glass notice, not a frosted slab', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass&readonly=1`)
  const notice = page.locator('[data-floating-footer]')
  await expect(notice.getByText(/這是你在 QQ/)).toBeVisible()
  await expectLiquidGlass('readonly', notice)
  await page.screenshot({ path: test.info().outputPath('readonly-notice.png') })
  await expectSolid(page, notice)
})

test("dialogs are the window's face, the command palette and controls share the glass without long tasks, and pairing lies on the window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 640 })
  await page.goto(gallery)
  await page.evaluate(() => {
    const long: number[] = []
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) long.push(entry.duration)
    }).observe({ type: 'longtask' })
    ;(window as unknown as { longTasks: number[] }).longTasks = long
  })
  await page.getByRole('button', { name: '開啟對話框', exact: true }).click()
  const dialog = page.getByRole('dialog')
  // meniscus-glass 0.2.0, as macOS 27 draws it: the Mac's sheet is no glass but the window's
  // opaque face, white (31, 29, 29 in the dark) and 16 round (scripts/native-ab); the glass it
  // opens with is its buttons'.
  for (const name of ['取消', '確認'])
    await expect(dialog.getByRole('button', { name, exact: true })).toHaveAttribute(
      'data-refracting',
      'true',
    )
  await expect.poll(() => dialog.evaluate((element) => element.getAnimations().length)).toBe(0)
  const face = () =>
    dialog.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        filter: style.backdropFilter,
        fill: style.backgroundColor,
        radius: style.borderTopLeftRadius,
      }
    })
  evidence.dialog = await face()
  expect(evidence.dialog).toEqual({ filter: 'none', fill: 'rgb(255, 255, 255)', radius: '16px' })
  // 8: opening the pane builds its buttons' lens without a long task.
  const long = await page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks)
  evidence.dialogLongTasks = long
  expect(long.filter((duration) => duration > 100)).toEqual([])
  await page.screenshot({ path: test.info().outputPath('dialog.png') })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  expect((await face()).fill).toBe('rgb(31, 29, 29)')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await expectSolid(page, dialog)
  await page.keyboard.press('Escape')
  // meniscus-glass 0.2.1, the look chosen for the Mac (docs/controls.md): held, each thumb swells
  // into iOS's lens at the Mac's density, a switch's and a segmented control's `ios.lens` and a
  // slider's `ios.slider.lens`: unblurred once fully pressed, bent once within its rim's band, and
  // given no colour of its own (a switch's and a segmented control's drawn on a plate the thumb
  // carries: dock-glass.ts).
  for (const [kind, control] of [
    ['toggle', page.getByRole('switch').first()],
    [
      'segment',
      page.locator('[data-glass="segment"]').first().locator('..').locator('button').first(),
    ],
    ['slider', page.locator('[data-glass="slider"]').first()],
  ] as const) {
    const thumb = page.locator(`[data-glass="${kind}"]`).first(),
      box = (await control.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expect(thumb).toHaveAttribute('data-refracting', 'true')
    const read = async () =>
      (await glassOf(thumb)).evaluate((element) => {
        const backdrop = getComputedStyle(element).backdropFilter,
          id = backdrop.match(/url\("?#(meniscus-glass-[^")]+)/)?.[1],
          filter = id ? document.getElementById(id) : null
        return {
          backdrop,
          blur: backdrop.match(/blur\(([\d.]+px)\)/)?.[1] ?? null,
          // One bend per map, however many strips it is worked out in (dock-glass.ts).
          bends: new Set(
            [...(filter?.querySelectorAll('feDisplacementMap') ?? [])].map((node) =>
              node.getAttribute('in2'),
            ),
          ).size,
          gain: Number(filter?.querySelector('[result="toned"]')?.getAttribute('k3')),
        }
      })
    await expect.poll(async () => (await read()).blur, kind).toBe('0px')
    const lens = await read()
    evidence[`${kind}Held`] = lens
    expect(lens.backdrop, kind).toMatch(/url\("#meniscus-glass-\d+"\)/)
    expect(lens.bends, kind).toBe(1)
    expect(lens.gain, kind).toBe(1)
    await page.mouse.up()
  }

  await page.goto(`${regressions}?case=palette`)
  const palette = page.locator('dialog[data-glass="palette"]')
  await expectLiquidGlass('palette', palette, 'spotlight')
  await page.screenshot({ path: test.info().outputPath('palette.png') })
  await expectSolid(page, palette)

  // Pairing is a page, not a pane over one (hig-audit.md §6): it lies on the window, no glass but
  // its buttons'.
  await page.goto('http://127.0.0.1:4178/pairing-regressions.html')
  await expect(page.locator('[data-page="connection"]').first()).toBeVisible()
  await expect(
    page.locator('[data-page="connection"] [data-glass]:not([data-glass="control"])'),
  ).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('pairing.png') })
})

test("the floating macOS sidebar is a pane's glass, untinted; a flush one is not glass", async ({
  page,
}) => {
  await page.goto(`${regressions}?case=settings-transition`)
  const sidebar = page.locator('[data-glass="sidebar"]')
  await expect(sidebar).toBeVisible()
  const glass = (platform: string) =>
    sidebar.evaluate((element, platform) => {
      document.documentElement.dataset.platform = platform
      const style = getComputedStyle(element)
      return { filter: style.backdropFilter, fill: style.backgroundColor, shadow: style.boxShadow }
    }, platform)
  // 9: on macOS it floats as the `sidebar` role's glass (a pane's, blurred by its size: 20pt at a
  // sidebar's), no tint, no shadow.
  const floating = await glass('darwin')
  expect(floating.filter).toMatch(/^blur\(20px\)/)
  expect(floating.fill).toBe('rgba(0, 0, 0, 0)')
  expect(floating.shadow).toBe('none')
  // On Windows and Linux the sidebar lies flush with the window, divided by a hairline.
  expect((await glass('win32')).filter).toBe('none')
})

test('no pane disperses, and blue buttons are the accent seen through glass', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass`)
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  // Dispersion cost a red and a blue bend on every frame; the Dock parts no colours (measured).
  const composer = page.locator('[data-region="composer"] > [data-glass="field"]')
  await expect(composer).toHaveAttribute('data-refracting', 'true')
  const bubble = page.locator('article[data-event-id="34"] [data-surface="bubble"]')
  const glass = await dockGlass(composer)
  evidence.bends = { composer: glass }
  // The bevel's bend alone.
  expect(glass.bends).toBe(1)
  // Content bends nothing at all (Q1 of the 液态玻璃组件统一 task book): it is only frosted, by the
  // backdrop blurred once, with no filter of its own.
  expect(await bubble.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe('none')

  await page.goto(gallery)
  const primary = page.getByRole('button', { name: '開啟對話框', exact: true })
  const look = (button: Locator) =>
    button.evaluate((node) => ({
      glass: node.dataset.glass,
      filter: getComputedStyle(node).backdropFilter,
      fill: getComputedStyle(node).backgroundImage,
      tint: getComputedStyle(node).backgroundColor,
    }))
  // A piece of a control's glass under the accent: no gradient in the colour. meniscus-glass
  // 0.2.0, as macOS 27 draws it (`.glassProminent`, scripts/native-ab): in the light its face is
  // the accent itself, solid, read (0, 119, 240) over grey 128 and (0, 130, 255) over the picture,
  // and drawn as their middle.
  await expect(primary).toHaveAttribute('data-refracting', 'true')
  const lit = await look(primary)
  evidence.tinted = lit
  expect(lit.glass).toBe('control')
  expect(lit.filter).toMatch(/#meniscus-glass-\d/)
  expect(lit.fill).toBe('none')
  const face = await primary.evaluate((node) => {
    const sample = document.createElement('canvas').getContext('2d')!
    sample.fillStyle = getComputedStyle(node).backgroundColor
    sample.fillRect(0, 0, 1, 1)
    return [...sample.getImageData(0, 0, 1, 1).data]
  })
  evidence.tintedFace = face
  expect(face[3]).toBe(255)
  for (const [k, native] of [0, 124.5, 247.5].entries())
    expect(Math.abs(face[k]! - native)).toBeLessThanOrEqual(2)
  // Disabled, it keeps its glass; only its ink fades.
  expect((await look(page.getByRole('button', { name: '停用', exact: true }))).filter).not.toBe(
    'none',
  )
})
