import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

const evidence: Record<string, unknown> = {}
test.afterAll(async () => {
  await writeFile(
    test.info().outputPath('popup-polish.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
})

// Holds every animation at its first frame, so a closing pane's glass can be read as it starts.
async function freeze(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Animation.enable')
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 })
  // The hold outlasts a navigation, so the next pane must be let go to grow.
  return () => cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
}
const box = (locator: Locator) =>
  locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  })
// What a pane shows of itself: its fill, and the filter over what lies under it.
const face = (locator: Locator) =>
  locator.evaluate((element) => ({
    fill: getComputedStyle(element).backgroundColor,
    filter: getComputedStyle(element).backdropFilter,
  }))
// The piece a closing pane leaves: its size, its face, and whether its bend and rim still exist.
const ghost = (page: Page) =>
  page
    .locator('[data-withdrawing]')
    .last()
    .evaluate((element: HTMLElement) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const filter = getComputedStyle(element).backdropFilter
      const id = filter.match(/url\("?#([^")]+)/)?.[1]
      return {
        box: { x, y, width, height },
        face: { fill: getComputedStyle(element).backgroundColor, filter },
        rim: !!id && !!document.getElementById(id)?.querySelector('[result="added"]'),
        bend: !!id && document.getElementById(id) instanceof SVGFilterElement,
      }
    })
const sameBox = (
  actual: { x: number; y: number; width: number; height: number },
  expected: { x: number; y: number; width: number; height: number },
) => {
  for (const key of ['x', 'y', 'width', 'height'] as const)
    expect(Math.abs(actual[key] - expected[key])).toBeLessThanOrEqual(1)
}

test('the Yuki switcher closes from its own button and withdraws as the same glass', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('http://127.0.0.1:4178/role-switcher.html')
  const toggle = page.getByRole('button', { name: '切換 Yuki', exact: true })
  const menu = page.getByRole('menu', { name: 'Yuki', exact: true })
  await toggle.click()
  await expect(menu).toHaveAttribute('data-refracting', 'true')
  // 1: the switcher's own button puts the menu away and it stays away.
  await toggle.click()
  await expect(menu).toHaveCount(0)
  await page.waitForTimeout(400)
  await expect(menu).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  await toggle.click()
  await expect(menu).toHaveAttribute('data-refracting', 'true')
  // The glass bends from its first frame; its size is read once it has grown.
  await menu.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  )
  const open = await box(menu)
  await freeze(page)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  // 2: the withdrawing glass keeps its light and its bend.
  const closing = await ghost(page)
  evidence.menu = { open, closing }
  expect(closing.rim).toBe(true)
  expect(closing.bend).toBe(true)
  sameBox(closing.box, open)
})

test('a sheet withdraws from the size it had, whether its owner clears it or removes it', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('http://127.0.0.1:4178/about-profile.html?collections=full')
  await page.getByRole('button', { name: /原有的個人記憶/ }).click()
  await page.getByRole('button', { name: '更正', exact: true }).first().click()
  const correction = page.getByRole('dialog', { name: '更正記憶', exact: true })
  // meniscus-glass 0.2.0, as macOS 27 draws it: the Mac's sheet is no glass but the window's
  // opaque face, white (scripts/native-ab); the glass it opens with is its buttons'.
  await expect(correction.getByRole('button', { name: '取消', exact: true })).toHaveAttribute(
    'data-refracting',
    'true',
  )
  await page.waitForTimeout(1200)
  // 5: the scrim only dims; a blurred window under the sheet costs every frame.
  expect(
    await correction.evaluate((dialog) => getComputedStyle(dialog, '::backdrop').backdropFilter),
  ).toBe('none')
  const corrected = { box: await box(correction), face: await face(correction) }
  expect(corrected.face).toEqual({ fill: 'rgb(255, 255, 255)', filter: 'none' })
  const thaw = await freeze(page)
  await correction.getByRole('button', { name: '取消', exact: true }).click()
  // 3: its owner clears the content as it closes; what shrinks away still starts at the open size,
  // and is the sheet as it was seen: its opaque face, not a clear pane.
  const correctionGhost = await ghost(page)
  evidence.correction = { open: corrected, closing: correctionGhost }
  sameBox(correctionGhost.box, corrected.box)
  expect(correctionGhost.face).toEqual(corrected.face)
  await thaw()

  await page.goto('http://127.0.0.1:4178/about-profile.html?administrator=true&avatar=supported')
  await page
    .getByRole('region', { name: '頭像', exact: true })
    .getByRole('button', { name: '更換頭像', exact: true })
    .click()
  const avatar = page.getByRole('dialog', { name: '更換 Yuki 的頭像' })
  await expect(avatar.getByRole('button', { name: '取消', exact: true })).toHaveAttribute(
    'data-refracting',
    'true',
  )
  await page.waitForTimeout(1200)
  const opened = { box: await box(avatar), face: await face(avatar) }
  expect(opened.face).toEqual({ fill: 'rgb(255, 255, 255)', filter: 'none' })
  await freeze(page)
  await avatar.getByRole('button', { name: '取消', exact: true }).click()
  await expect(avatar).toHaveCount(0)
  // 4: removed with its owner, the sheet still withdraws from the size it had, as it was seen.
  const avatarGhost = await ghost(page)
  evidence.avatar = { open: opened, closing: avatarGhost }
  sameBox(avatarGhost.box, opened.box)
  expect(avatarGhost.face).toEqual(opened.face)
})

test('the command palette scrim only dims', async ({ page }) => {
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=palette')
  const palette = page.locator('dialog[data-glass="palette"]')
  await expect(palette).toBeVisible()
  // 5
  expect(
    await palette.evaluate((dialog) => getComputedStyle(dialog, '::backdrop').backdropFilter),
  ).toBe('none')
})

// A drawn ring: any box-shadow spread around the pane in a colour that is not transparent.
const rings = (shadow: string) =>
  [...shadow.matchAll(/(rgba?\([^)]*\)|color\([^)]*\)) 0px 0px 0px (\d+(?:\.\d+)?)px/g)].filter(
    ([, colour]) => !/,\s*0\)$|\/ 0\)$/.test(colour!),
  ).length

test('glass panes draw no frame of their own around or across their edge', async ({ page }) => {
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=palette')
  const palette = page.locator('dialog[data-glass="palette"]')
  const search = palette.locator('input').first()
  await expect(search).toBeFocused()
  const look = () =>
    page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('dialog[data-glass="palette"]')!
      const input = pane.querySelector('input')!
      return {
        pane: getComputedStyle(pane).boxShadow,
        outline: getComputedStyle(input).outlineStyle,
        inset: getComputedStyle(input).boxShadow,
        line: getComputedStyle(input).borderBottomColor,
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent'),
      }
    })
  // 11: the palette's only frame is its material's own hairline (meniscus-glass, macos.ts: a
  // menu's outside), and its focused search draws none.
  const normal = await look()
  evidence.palette = normal
  expect(rings(normal.pane)).toBe(1)
  expect(normal.outline).toBe('none')
  expect(normal.inset).toBe('none')
  await page.evaluate(() => (document.documentElement.dataset.contrast = 'true'))
  const contrast = await look()
  evidence.paletteContrast = contrast
  expect(contrast.inset).toBe('none')
})

test('the menu and sheets draw no frame, and a focused composer stays its own shape', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/role-switcher.html')
  await page.getByRole('button', { name: '切換 Yuki', exact: true }).click()
  const menu = page.getByRole('menu', { name: 'Yuki', exact: true })
  // Read once its glass is on, with the material's own outside.
  await expect(menu).toHaveAttribute('data-refracting', 'true')
  const menuShadow = await menu.evaluate((element) => getComputedStyle(element).boxShadow)
  evidence.menuShadow = menuShadow
  // 11: meniscus-glass 0.2.0, as macOS 27 draws a menu an app opens (`macos.menu.app`,
  // scripts/native-ab): no hairline outside it, only its shadow.
  expect(rings(menuShadow)).toBe(0)

  await page.goto('http://127.0.0.1:4178/about-profile.html?collections=full')
  await page.getByRole('button', { name: /原有的個人記憶/ }).click()
  await page.getByRole('button', { name: '更正', exact: true }).first().click()
  const sheet = page.getByRole('dialog', { name: '更正記憶', exact: true })
  await expect(sheet).toBeVisible()
  expect(rings(await sheet.evaluate((element) => getComputedStyle(element).boxShadow))).toBe(0)

  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=conversation-glass')
  const composer = page.locator('[data-region="composer"] [data-glass="field"]')
  await expect(composer).toHaveAttribute('data-refracting', 'true')
  const focused = () =>
    composer.evaluate((element) => ({
      outline: getComputedStyle(element).outlineStyle,
      shadow: getComputedStyle(element).boxShadow,
    }))
  // The composer's field is glass (meniscus-glass's TextArea, role "field"), which draws no focus
  // ring: focused, it looks as it did, with no shadow around or inside it.
  const resting = await focused()
  await page.getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true }).click()
  const normal = await focused()
  evidence.composer = { resting, normal }
  expect(normal).toEqual(resting)
  expect(rings(normal.shadow)).toBe(0)
  expect(normal.shadow).not.toContain('inset')
  // Increased contrast adds a line on the glass edge itself, not one outside it.
  await page.evaluate(() => (document.documentElement.dataset.contrast = 'true'))
  const contrast = await focused()
  evidence.composerContrast = contrast
  expect(contrast.outline).toBe('none')
  expect(rings(contrast.shadow)).toBeGreaterThan(0)
})
