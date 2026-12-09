import { expect, test, type Page } from '@playwright/test'

const gallery = 'http://127.0.0.1:4178/components.html'
const counts = async (page: Page) =>
  JSON.parse((await page.getByLabel('互動次數').textContent())!) as {
    switch: number
    segment: number
    button: number
  }
// How bright a picture is against another of the same place, by the mean of their channels.
const brightness = (page: Page, before: Buffer, after: Buffer) =>
  page.evaluate(
    async (pictures) => {
      const [a, b] = await Promise.all(
        pictures.map(async (bytes) => {
          const image = new Image()
          image.src = 'data:image/png;base64,' + bytes
          await image.decode()
          const canvas = new OffscreenCanvas(image.width, image.height),
            context = canvas.getContext('2d')!
          context.drawImage(image, 0, 0)
          const data = context.getImageData(0, 0, image.width, image.height).data
          let sum = 0
          for (let k = 0; k < data.length; k += 4) sum += data[k]! + data[k + 1]! + data[k + 2]!
          return sum
        }),
      )
      return b! / a!
    },
    [before.toString('base64'), after.toString('base64')],
  )
test('press feedback never delays the action and clears after rapid clicks, leave and cancellation', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(gallery)
  const button = page.getByRole('button', { name: '次要', exact: true }),
    bounds = (await button.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.waitForTimeout(300)
  const rest = await button.screenshot()
  await page.mouse.down()
  await expect(button).toHaveAttribute('data-held', 'true')
  // meniscus-glass 0.2.0, as macOS 27 draws it: a held button does not grow, and its glass turns
  // evenly darker in the light, 0.1 black laid over it, label and all (196 to 177 over grey 128,
  // scripts/native-ab).
  await expect
    .poll(async () => brightness(page, rest, await button.screenshot()))
    .toBeCloseTo(0.9, 1)
  expect(await button.boundingBox()).toEqual(bounds)
  await page.screenshot({ path: test.info().outputPath('control-press-held.png') })
  expect((await counts(page)).button).toBe(0)
  await page.mouse.up()
  await expect.poll(async () => (await counts(page)).button).toBe(1)
  await button.click()
  await button.click()
  await expect.poll(async () => (await counts(page)).button).toBe(3)
  await expect(button).toHaveCSS('scale', 'none')
  await page.mouse.move(bounds.x + 12, bounds.y + 12)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width + 40, bounds.y + 12)
  await page.mouse.up()
  expect((await counts(page)).button).toBe(3)
  await expect(button).toHaveCSS('scale', 'none')
  await button.focus()
  await page.keyboard.press('Space')
  await expect.poll(async () => (await counts(page)).button).toBe(4)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button.scrollIntoViewIfNeeded()
  const reducedBounds = (await button.boundingBox())!,
    point = {
      x: reducedBounds.x + reducedBounds.width / 2,
      y: reducedBounds.y + reducedBounds.height / 2,
    }
  const hit = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent,
    point,
  )
  expect(hit, JSON.stringify({ original: bounds, current: reducedBounds, point })).toBe('次要')
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await expect(button).toHaveCSS('scale', 'none')
  await page.mouse.up()
  await page.getByRole('button', { name: '停用', exact: true }).hover()
  await expect.poll(async () => (await counts(page)).button).toBe(5)
})

test('segmented selection and switches commit once per drag and cancel without a commit', async ({
  page,
}) => {
  await page.goto(gallery)
  const light = page.getByRole('radio', { name: '淺色', exact: true }),
    dark = page.getByRole('radio', { name: '深色', exact: true })
  const a = (await light.boundingBox())!,
    b = (await dark.boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + 13)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + 13, { steps: 6 })
  const pill = page.getByRole('radiogroup', { name: '預覽主題' }).locator('[data-glass=segment]')
  await expect
    .poll(() => pill.evaluate((node) => Number(node.style.getPropertyValue('--glass-pressure'))))
    .toBeGreaterThan(0.5)
  await expect(light).toHaveAttribute('aria-checked', 'true')
  await page.mouse.up()
  await expect(dark).toHaveAttribute('aria-checked', 'true')
  expect((await counts(page)).segment).toBe(1)
  await page.mouse.move(b.x + 30, b.y + 13)
  await page.mouse.down()
  await page.mouse.move(a.x + 30, a.y + 13, { steps: 4 })
  await page.mouse.move(b.x + 30, b.y + 13, { steps: 4 })
  await page.mouse.up()
  expect((await counts(page)).segment).toBe(1)
  await dark.press('ArrowLeft')
  await expect(light).toBeFocused()
  expect((await counts(page)).segment).toBe(2)
  const toggle = page.getByRole('switch', { name: '測試切換' }),
    t = (await toggle.boundingBox())!
  await page.mouse.move(t.x + 10, t.y + 11)
  await page.mouse.down()
  await page.mouse.move(t.x + 28, t.y + 11, { steps: 4 })
  await page.mouse.up()
  await expect(toggle).toBeChecked()
  expect((await counts(page)).switch).toBe(1)
  await page.mouse.move(t.x + 28, t.y + 11)
  await page.mouse.down()
  await page.mouse.move(t.x + 9, t.y + 11, { steps: 4 })
  await page.dispatchEvent('body', 'pointercancel', { pointerId: 1 })
  await page.mouse.up()
  await expect(toggle).toBeChecked()
  expect((await counts(page)).switch).toBe(1)
  await toggle.press('Space')
  await expect(toggle).not.toBeChecked()
  expect((await counts(page)).switch).toBe(2)
})

test('slider follows the pointer with no value spring and survives cancellation, external synchronization and reduced motion', async ({
  page,
}) => {
  await page.goto(gallery)
  const slider = page.getByRole('slider', { name: '測試縮放' }),
    bounds = (await slider.boundingBox())!,
    thumb = slider.locator('[data-glass="slider"]')
  // meniscus-glass 0.2.1, the look chosen for the Mac (docs/controls.md): iOS's slider at the
  // Mac's density, its thumb a white capsule resting at 32 by 20 and 50 by 32 held (6/7 of iOS's
  // 37 by 24 and 59 by 38). Its centre runs from half its resting width in from either end.
  expect(await thumb.boundingBox()).toMatchObject({ width: 32, height: 20 })
  const x = (fraction: number) => bounds.x + 16 + (bounds.width - 32) * fraction,
    y = bounds.y + bounds.height / 2
  await page.mouse.move(x(0.5), y)
  await page.mouse.down()
  await expect
    .poll(() => thumb.evaluate((node) => Number(node.style.getPropertyValue('--glass-pressure'))))
    .toBeGreaterThan(0.5)
  await expect(slider).toHaveAttribute('aria-valuenow', '250')
  await page.mouse.move(x(0.8), y, { steps: 5 })
  await expect
    .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
    .toBeCloseTo(340, 0)
  await page.mouse.move(bounds.x + bounds.width + 100, y)
  await expect(slider).toHaveAttribute('aria-valuenow', '400')
  await page.dispatchEvent('body', 'pointercancel', { pointerId: 1 })
  await page.mouse.up()
  await expect(slider).toHaveAttribute('aria-valuenow', '400')
  await slider.press('Home')
  await expect(slider).toHaveAttribute('aria-valuenow', '100')
  await slider.press('Shift+ArrowRight')
  await expect(slider).toHaveAttribute('aria-valuenow', '125')
  await slider.press('PageUp')
  await expect(slider).toHaveAttribute('aria-valuenow', '150')
  await page.getByRole('button', { name: '稍後同步外部值' }).click()
  await page.mouse.move(x(0.5), y)
  await page.mouse.down()
  await expect(page.getByLabel('縮放讀數')).toHaveText('125%')
  await expect(slider).toHaveAttribute('aria-valuenow', '250')
  await page.mouse.up()
  await expect(slider).toHaveAttribute('aria-valuenow', '125')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.mouse.move(x(0.9), y)
  await page.mouse.down()
  await expect
    .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
    .toBeCloseTo(370, 0)
  // Held with reduced motion it swells to the Mac's 50 by 32 and is never stretched along the drag.
  await expect
    .poll(async () => {
      const box = (await thumb.boundingBox())!
      return [box.width, box.height]
    })
    .toEqual([50, 32])
  await expect
    .poll(() => thumb.evaluate((node) => Number(node.style.getPropertyValue('--glass-pressure'))))
    .toBe(1)
  await page.mouse.up()
  await page.screenshot({ path: test.info().outputPath('controls-frosted.png') })
})

test('SVG lens really displaces backdrop pixels while foreground text stays sharp', async ({
  page,
}) => {
  await page.goto(gallery)
  const sample = page.getByTestId('lens-sample'),
    lens = sample.locator('[data-glass=bar]')
  await expect(lens).toHaveAttribute('data-refracting', 'true')
  const on = await sample.screenshot()
  await page.getByRole('button', { name: '只切換像素折射', exact: true }).click()
  const off = await sample.screenshot()
  const pixels = await page.evaluate(
    async ({ on, off }) => {
      const decode = async (bytes: string) => {
        const image = new Image()
        image.src = 'data:image/png;base64,' + bytes
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        return {
          width: image.width,
          height: image.height,
          data: context.getImageData(0, 0, image.width, image.height).data,
        }
      }
      const a = await decode(on),
        b = await decode(off)
      let changed = 0
      // The red text sits in the middle third: where its solid strokes lie, in each picture.
      const text = (picture: typeof a) => {
        const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity, ink: 0 }
        for (let k = 0; k < picture.data.length; k += 4) {
          const x = (k / 4) % picture.width,
            y = Math.floor(k / 4 / picture.width)
          if (x < picture.width / 3 || x > (2 * picture.width) / 3) continue
          if (picture.data[k]! > 180 && picture.data[k + 1]! < 80 && picture.data[k + 2]! < 80) {
            box.ink++
            box.left = Math.min(box.left, x)
            box.right = Math.max(box.right, x)
            box.top = Math.min(box.top, y)
            box.bottom = Math.max(box.bottom, y)
          }
        }
        return box
      }
      for (let k = 0; k < a.data.length; k += 4)
        if (
          Math.abs(a.data[k]! - b.data[k]!) +
            Math.abs(a.data[k + 1]! - b.data[k + 1]!) +
            Math.abs(a.data[k + 2]! - b.data[k + 2]!) >
          30
        )
          changed++
      return { changed, on: text(a), off: text(b) }
    },
    { on: on.toString('base64'), off: off.toString('base64') },
  )
  expect(pixels.changed).toBeGreaterThan(100)
  expect(pixels.on.ink).toBeGreaterThan(20)
  // The text is drawn over the glass, not through it: it stays exactly where it was. (Its
  // antialiased edge blends with a backdrop the glass has bent and lit, so only solid ink counts.)
  const { ink: inkOn, ...placeOn } = pixels.on,
    { ink: inkOff, ...placeOff } = pixels.off
  expect(placeOn).toEqual(placeOff)
  expect(Math.abs(inkOn - inkOff)).toBeLessThanOrEqual(inkOff * 0.1)
})
