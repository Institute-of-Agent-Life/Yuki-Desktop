import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

type FlowWindow = Window & {
  regression: {
    connection(state: 'online'): void
    confirmGlassSend(): void
    receiveGlassPicture(content: string, sticker: boolean): void
    receiveGlassReply(text: string): void
  }
  flow: { frames: Frame[]; stop(): void }
}
interface Frame {
  t: number
  scroll: number
  end: number
  earlier: number
  noteTop: number | null
  noteOpacity: number | null
}

async function openConversation(page: Page) {
  // A short window, so the conversation scrolls and every arrival has to move it.
  await page.setViewportSize({ width: 1100, height: 560 })
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=conversation-glass')
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  await page.evaluate(() => (window as unknown as FlowWindow).regression.connection('online'))
  const log = page.getByRole('log', { name: '對話訊息' })
  await expect
    .poll(() => log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThan(2)
  return log
}

// Records what a person sees every frame, in real time, until stopped.
const record = (page: Page) =>
  page.evaluate(() => {
    const log = document.querySelector<HTMLElement>('[role="log"]')!
    const earlier = log.querySelector<HTMLElement>('article[data-event-id="34"]')!
    const frames: Frame[] = []
    let live = true
    const start = performance.now()
    const tick = () => {
      const note = log.querySelector<HTMLElement>('[data-processing]')
      frames.push({
        t: performance.now() - start,
        scroll: log.scrollTop,
        end: log.scrollHeight - log.clientHeight,
        earlier: earlier.getBoundingClientRect().top,
        noteTop: note ? note.getBoundingClientRect().top : null,
        noteOpacity: note ? parseFloat(getComputedStyle(note).opacity) : null,
      })
      if (live) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    ;(window as unknown as FlowWindow).flow = { frames, stop: () => (live = false) }
  })
const stop = (page: Page) =>
  page.evaluate(() => {
    const flow = (window as unknown as FlowWindow).flow
    flow.stop()
    return flow.frames
  })
const steps = (values: number[]) =>
  values.slice(1).map((value, index) => Math.abs(value - values[index]!))

test('a message and its reply move the conversation on one spring, without a single jump', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const log = await openConversation(page)
  const draft = page.getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true })
  await draft.fill('請把下次訪談要追問的問題加進摘要。')
  await record(page)
  await page.getByRole('button', { name: '送出', exact: true }).click()
  await page.waitForTimeout(400)
  await page.evaluate(() => (window as unknown as FlowWindow).regression.confirmGlassSend())
  const note = page.locator('[role="log"] [data-processing]')
  await expect(note).toBeVisible()
  await page.waitForTimeout(900)
  const replied = await page.evaluate(() => performance.now())
  await page.evaluate(() =>
    (window as unknown as FlowWindow).regression.receiveGlassReply(
      '已把問題放在摘要最後，並附上原始訪談的來源。',
    ),
  )
  // 7: the finished request passes silently under its message.
  await expect(note).toHaveCount(0)
  await expect(
    page.locator('article[data-message-request]').getByText('已取得原回執', { exact: true }),
  ).toHaveCount(0)
  await page.waitForTimeout(900)
  const frames = await stop(page)
  const scrolls = frames.map((frame) => frame.scroll)
  const total = Math.max(...scrolls) - Math.min(...scrolls)
  // 1: the list never jumps, from send to reply.
  expect(total).toBeGreaterThan(40)
  expect(Math.max(...steps(scrolls))).toBeLessThanOrEqual(Math.min(40, total * 0.4))
  // 2: earlier messages glide too.
  expect(Math.max(...steps(frames.map((frame) => frame.earlier)))).toBeLessThanOrEqual(40)
  // 5: the note moves only smoothly, pushed down by the reply.
  const noted = frames.filter((frame) => frame.noteTop !== null)
  expect(Math.max(...steps(noted.map((frame) => frame.noteTop!)))).toBeLessThanOrEqual(40)
  // 6 and 7 (表情与处理提示任务书): from the note appearing to the reply, nothing moves, so a send
  // scrolls once; and from send to reply the list only goes on and only grows, never back.
  const start = frames[0]!.t + (await page.evaluate(() => performance.now())) - replied,
    waiting = frames.filter((frame) => frame.noteTop !== null && frame.t < frames.at(-1)!.t - start)
  const quiet = waiting.slice(Math.ceil(waiting.length / 3))
  expect(new Set(quiet.map((frame) => Math.round(frame.scroll))).size).toBe(1)
  expect(new Set(quiet.map((frame) => frame.end)).size).toBe(1)
  expect(new Set(quiet.map((frame) => Math.round(frame.earlier))).size).toBe(1)
  expect(
    Math.min(...frames.slice(1).map((frame, index) => frame.scroll - frames[index]!.scroll)),
  ).toBeGreaterThan(-1)
  expect(
    Math.min(...frames.slice(1).map((frame, index) => frame.end - frames[index]!.end)),
  ).toBeGreaterThanOrEqual(0)
  // 8: it fades in and out over several frames instead of appearing or vanishing at once.
  const opacities = noted.map((frame) => frame.noteOpacity!)
  const peak = opacities.indexOf(Math.max(...opacities))
  expect(opacities.slice(0, peak).filter((value) => value < 0.99).length).toBeGreaterThanOrEqual(5)
  expect(opacities.slice(peak).filter((value) => value < 0.99).length).toBeGreaterThanOrEqual(5)
  // 3: the sent bubble ends where it rests, at the end of the list.
  const last = frames.at(-1)!
  expect(Math.abs(last.end - last.scroll)).toBeLessThan(2)
  expect(
    await page
      .locator('article[data-message-request] [data-surface="bubble"]')
      .evaluate((surface) => getComputedStyle(surface.parentElement!).transform),
  ).toBe('none')
  await writeFile(
    test.info().outputPath('message-flow.json'),
    JSON.stringify({ total, frames }, null, 2) + '\n',
  )
  await log.evaluate(() => {})
})

/*
 * A slow compositor (the macOS CI runner) can start an animation a frame after the frame it was
 * created for: for that frame the animation is before its start. Failure cases, written first:
 * J1 The processing note, created at full opacity, shows fully opaque for that frame before
 *    fading in (sampled on CI as 0, 0, 1, 0.05, 0.14 …).
 * J2 A row pushed down by the reply shows at its new place for that frame and then jumps back
 *    to slide there (sampled on CI as the note moving +80 px, then -92 px).
 * Every conversation motion therefore holds its first frame until it starts.
 */
test('a conversation motion that starts a frame late holds its first frame instead of jumping', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openConversation(page)
  await page.getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true }).fill('晚一幀開始')
  await page.getByRole('button', { name: '送出', exact: true }).click()
  await page.waitForTimeout(400)
  // Every animation in the list, moved to start later than now, as the slow compositor does.
  const late = () =>
    page.evaluate(() => {
      const log = document.querySelector<HTMLElement>('[role="log"]')!
      const now = document.timeline.currentTime as number
      // The waiting dots' own CSS loop is not a motion that starts once.
      const motions = log
        .getAnimations({ subtree: true })
        .filter((animation) => !(animation instanceof CSSAnimation))
      return motions.map((animation) => {
        animation.startTime = now + 200
        const effect = animation.effect as KeyframeEffect
        return {
          target: (effect.target as HTMLElement).dataset.processing !== undefined ? 'note' : 'row',
          progress: effect.getComputedTiming().progress,
        }
      })
    })
  await page.evaluate(() => (window as unknown as FlowWindow).regression.confirmGlassSend())
  await expect(page.locator('[role="log"] [data-processing]')).toBeVisible()
  // J1: the note's fade, before it starts, is at its first frame (progress 0), not absent.
  const fading = await late()
  expect(fading.filter((item) => item.target === 'note')).toEqual([{ target: 'note', progress: 0 }])
  expect(
    await page
      .locator('[role="log"] [data-processing]')
      .evaluate((note) => getComputedStyle(note).opacity),
  ).toBe('0')
  await page.waitForTimeout(900)
  await page.evaluate(() =>
    (window as unknown as FlowWindow).regression.receiveGlassReply('晚一幀開始的回覆。'),
  )
  // J2: rows pushed by the reply, before their slide starts, stay where they were pushed from.
  const pushed = await late()
  expect(pushed.length).toBeGreaterThan(0)
  expect(pushed.filter((item) => item.progress !== 0)).toEqual([])
})

test('the person scrolling during a glide takes the list back at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const log = await openConversation(page)
  await page.getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true }).fill('滾動中途接手')
  await page.getByRole('button', { name: '送出', exact: true }).click()
  const box = (await log.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -300)
  await page.waitForTimeout(1200)
  // 8: the glide stopped, the list stays where the person took it, and it is no longer "at the end".
  expect(
    await log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
  ).toBeGreaterThan(64)
  await page.evaluate(() => (window as unknown as FlowWindow).regression.confirmGlassSend())
  await expect(page.getByRole('button', { name: /新訊息/ })).toBeVisible()
})

test('with reduced motion the list reaches the end at once and nothing glides', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const log = await openConversation(page)
  await page.getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true }).fill('立即到底')
  await record(page)
  await page.getByRole('button', { name: '送出', exact: true }).click()
  await page.evaluate(() => (window as unknown as FlowWindow).regression.confirmGlassSend())
  await page.waitForTimeout(600)
  const frames = await stop(page)
  // 9: one move to the end, no frames in between.
  const moves = steps(frames.map((frame) => frame.scroll)).filter((step) => step > 0.5)
  expect(moves.length).toBeLessThanOrEqual(2)
  expect(
    await log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
  ).toBeLessThan(2)
  expect(await page.locator('[role="log"] [data-liquid]').count()).toBe(0)
})

test('a scroll made by anything else, like a jump to a message, also stops a glide', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const log = await openConversation(page)
  await page
    .getByRole('textbox', { name: '和 Yuki 說點什麼', exact: true })
    .fill('程式捲動中途接手')
  await page.getByRole('button', { name: '送出', exact: true }).click()
  // 8: a programmatic scroll during the glide, as a jump to an earlier message makes. The draft
  // rising in the list means its glide has begun; a scroll before that is overtaken by the send.
  await expect(page.locator('[role="log"] [data-liquid]')).not.toHaveCount(0)
  // A scroll to where the glide has not yet left would move nothing; wait until it has moved.
  const from = await log.evaluate((node) => node.scrollTop)
  await expect.poll(() => log.evaluate((node) => node.scrollTop)).toBeGreaterThan(from + 2)
  await log.evaluate((node) => (node.scrollTop = 0))
  await page.waitForTimeout(1200)
  expect(await log.evaluate((node) => node.scrollTop)).toBeLessThan(2)
  await page.evaluate(() => (window as unknown as FlowWindow).regression.confirmGlassSend())
  await expect(page.getByRole('button', { name: /新訊息/ })).toBeVisible()
})

test('a glide yields to any other scroll even on a list the app has not placed before', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('http://127.0.0.1:4178/components.html')
  // 8, on a fresh list: the glide owns the place it starts from, so a scroll before its first frame
  // is someone else's.
  const top = await page.evaluate(
    async (module) => {
      const { glide } = (await import(/* @vite-ignore */ module)) as {
        glide(list: HTMLElement, top: number | 'end'): void
      }
      const list = document.createElement('div')
      list.style.cssText =
        'position:fixed;inset:0 auto auto 0;width:200px;height:200px;overflow:auto'
      list.innerHTML = '<div style="height:2000px"></div>'
      document.body.append(list)
      list.scrollTop = 500
      glide(list, 'end')
      list.scrollTop = 0
      await new Promise((resolve) => setTimeout(resolve, 800))
      return list.scrollTop
    },
    `/@fs/${process.cwd().replace(/\\/g, '/').replace(/^\//, '')}/src/renderer/motion/glide.ts`,
  )
  expect(top).toBeLessThan(2)
})

/*
 * Failure cases before the fix:
 * F1 After the app places/glides the list, an external scroll (scrolling back to the bottom or
 *    scrollIntoViewIfNeeded() during a glide) moves scrollTop away from the stale `placed` value.
 *    onScroll sees the list is at the bottom (setBottom(true)) but leaves `placed` stale, so
 *    movedByOther(log) stays true permanently.
 * F2 When a tall reply (> 64px, e.g. rich Markdown + Mermaid) then arrives, log.scrollHeight grows
 *    before useEffect checks following(log); movedByOther(log) is still true and the new height
 *    exceeds 64px, so following(log) returns false, the list stays above the new message (showing
 *    "新訊息"), and an offscreen [data-mermaid] block > 120px below the viewport never hydrates.
 */
test('returning to the end by external scroll still follows a tall Mermaid reply', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const log = await openConversation(page)
  // Let the app place the list once so `placed` is recorded on `log`.
  await page.evaluate(() =>
    (window as unknown as FlowWindow).regression.receiveGlassReply('先讓列表滑動到底部。'),
  )
  await expect(log.getByText('先讓列表滑動到底部。', { exact: true })).toBeVisible({ timeout: 5000 })
  await expect
    .poll(() => log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), {
      timeout: 5000,
    })
    .toBeLessThan(2)
  // Scroll up away from the end, receive a message so the end moves past the last app-placed
  // scrollTop, then scroll manually back to the new end (and wait for onScroll to settle).
  await log.evaluate((node) => {
    node.scrollTop = 60
  })
  await expect
    .poll(() => log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), {
      timeout: 5000,
    })
    .toBeGreaterThan(64)
  await page.waitForTimeout(100)
  await page.evaluate(() =>
    (window as unknown as FlowWindow).regression.receiveGlassReply(
      '離底時到達的訊息，讓新底部位置不同於上次應用放置的位置。',
    ),
  )
  await expect(page.getByRole('button', { name: /新訊息/ })).toBeVisible({ timeout: 5000 })
  await log.evaluate((node) => {
    node.scrollTop = node.scrollHeight - node.clientHeight
  })
  await expect
    .poll(() => log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), {
      timeout: 5000,
    })
    .toBeLessThan(2)
  await page.waitForTimeout(100)
  // Now a tall Markdown reply (> 64px before Mermaid) arrives while the viewer is at the end.
  const tallMd = [
    '# Local rich text',
    '',
    '$x^2 + y^2$',
    '',
    '$$',
    '\\frac{1}{2}',
    '$$',
    '',
    '`$literal$`',
    '',
    '```mermaid',
    'graph LR',
    'A[Input]-->B[Output]',
    '```',
  ].join('\n')
  await page.evaluate(
    (text) => (window as unknown as FlowWindow).regression.receiveGlassPicture(text, false),
    tallMd,
  )
  const latest = log.locator('article').last()
  await expect(latest.locator('[data-mermaid] svg')).toBeVisible({ timeout: 10000 })
  await expect(latest.locator('[data-mermaid] svg')).toContainText('Input', { timeout: 5000 })
  await expect
    .poll(() => log.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), {
      timeout: 5000,
    })
    .toBeLessThan(2)
  await expect(page.getByRole('button', { name: /新訊息/ })).toHaveCount(0)
  const settled = await log.evaluate((node) => ({
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
    distanceFromEnd: node.scrollHeight - node.clientHeight - node.scrollTop,
  }))
  await writeFile(
    test.info().outputPath('return-to-end-flow.json'),
    JSON.stringify(settled, null, 2) + '\n',
  )
})
