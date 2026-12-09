import { category } from '../fixtures/navigation'
import { randomUUID } from 'node:crypto'
import { paneBlur } from '../fixtures/dock-glass'
import { expect, test } from '@playwright/test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pairUI, yukiFixture } from '../fixtures/backend'
import { launchShell } from '../fixtures/shell-app'
import { captureViewport, contentSize } from '../fixtures/visual'
import { chooseTransparency } from '../fixtures/transparency'

test('frosted workspace keeps its paper, floating controls, real receipts and drafts across appearances and sizes', async () => {
  test.setTimeout(180000)
  const external = process.env.YUKI_DESKTOP_NATIVE_BACKEND_URL?.replace(/\/+$/, '')
  const rig = external ? undefined : await yukiFixture({ character: true, prompts: true })
  const base = external ?? rig!.base
  expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(base).hostname)
  const data = await mkdtemp(join(tmpdir(), 'yuki-frosted-')),
    app = await launchShell(data)
  const stages: unknown[] = [],
    evidence: Record<string, unknown> = { data, stages }
  let success = false
  try {
    const page = await app.firstWindow()
    const native = await app.evaluate(({ app, BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0]!,
        rendererPid = win.webContents.getOSProcessId()
      return {
        platform: process.platform,
        packaged: app.isPackaged,
        pid: process.pid,
        workArea: screen.getDisplayMatching(win.getBounds()).workArea,
        sandboxed: app.getAppMetrics().find((entry) => entry.pid === rendererPid)?.sandboxed,
        linuxSeccomp:
          process.platform === 'linux'
            ? process
                .getBuiltinModule('node:fs')
                .readFileSync(`/proc/${rendererPid}/status`, 'utf8')
                .match(/^Seccomp:\s+(\d+)$/m)?.[1]
            : undefined,
        noSandbox: app.commandLine.hasSwitch('no-sandbox'),
      }
    })
    evidence.native = native
    if (native.platform === 'linux') expect(native.linuxSeccomp).toBe('2')
    else expect(native.sandboxed).toBe(true)
    expect(native.noSandbox).toBe(false)
    if (process.env.YUKI_ELECTRON_EXECUTABLE) expect(native.packaged).toBe(true)
    const link = await fetch(base + '/__test/link-code', { method: 'POST' })
    expect(link.ok).toBe(true)
    await pairUI(page, base, ((await link.json()) as { code: string }).code, '霜面桌面驗證', 20000)
    const composer = page.locator('[data-region="composer"]:visible > [data-glass="field"]'),
      input = composer.getByRole('textbox')
    const marker = randomUUID()
    const text =
      marker +
      '\n' +
      Array.from(
        { length: 80 },
        (_, index) => `${index + 1}. 核對真實對話、原回執與玻璃捲動邊緣。`,
      ).join('\n')
    await input.fill(text)
    await composer.getByRole('button', { name: '送出', exact: true }).click()
    const original = page
      .getByRole('article', { name: '你的訊息', exact: true })
      .filter({ hasText: marker })
    await expect(original).toHaveCount(1)
    const event = await original.getAttribute('data-event-id')
    expect(Number(event)).toBeGreaterThan(0)
    evidence.event = event
    const draft = '浮動輸入框保留真實草稿\n第二行，跨外觀與視窗尺寸仍然存在。'
    await input.fill(draft)
    const sizes =
      native.platform === 'win32'
        ? [
            [1360, 833],
            [1100, 760],
            [960, 492],
          ]
        : [
            [1440, 900],
            [1100, 760],
            [960, 492],
          ]
    for (const mode of ['light', 'dark', 'opaque', 'contrast'] as const) {
      await contentSize(app, page, sizes[0]![0]!, sizes[0]![1]!)
      await page.keyboard.press('ControlOrMeta+,')
      await category(page, '外觀').click()
      await page
        .getByRole('radio', { name: mode === 'dark' ? '深色' : '淺色', exact: true })
        .click()
      await chooseTransparency(page, mode === 'opaque' ? 0 : 70)
      for (const [name, checked] of [['增加對比', mode === 'contrast']] as const) {
        const toggle = page.getByRole('switch', { name, exact: true })
        if ((await toggle.getAttribute('aria-checked')) !== String(checked)) await toggle.click()
        await expect(toggle).toHaveAttribute('aria-checked', String(checked))
      }
      await page.getByRole('button', { name: '返回', exact: true }).click()
      for (const [width, height] of sizes) {
        const method = await contentSize(app, page, width!, height!)
        await expect(input).toHaveValue(draft)
        await expect(composer.getByRole('button', { name: '送出', exact: true })).toBeInViewport({
          ratio: 1,
        })
        const geometry = await composer.evaluate((node) => {
          const main = node.closest('section')!,
            mainRect = main.getBoundingClientRect(),
            footer = node.getBoundingClientRect()
          const paper = getComputedStyle(main),
            toolbar = main.querySelector<HTMLElement>('[data-region="toolbar"]')!
          const glass = toolbar.querySelector<HTMLElement>('[data-glass="bar"]')!
          const log = main.querySelector<HTMLElement>('[role="log"]')!,
            styles = getComputedStyle(node)
          return {
            paper: paper.backgroundColor,
            radius: paper.borderRadius,
            inset: mainRect.y,
            bottom: mainRect.bottom - footer.bottom,
            toolbarPosition: getComputedStyle(toolbar).position,
            toolbarHeight: toolbar.getBoundingClientRect().height,
            capsuleHeight: glass.getBoundingClientRect().height,
            filter: styles.backdropFilter,
            size: [footer.width, footer.height] as const,
            refract: styles.getPropertyValue('--refract'),
            bends: !!document
              .getElementById(styles.getPropertyValue('--refract').match(/#([^)]+)\)/)?.[1] ?? '')
              ?.querySelector('feDisplacementMap'),
            gpu: document.documentElement.dataset.gpuCompositing,
            footerHeight: footer.height,
            logPadding: parseFloat(getComputedStyle(log).paddingBottom),
            opaque: document.documentElement.dataset.opaque,
            material: document.documentElement.dataset.material,
            htmlWidth: document.documentElement.scrollWidth,
            viewport: innerWidth,
          }
        })
        // The page is its own colour, solid without the system's frost and a thin wash over it
        // (全局透明磨砂 task book).
        if (geometry.material === 'none')
          expect(geometry.paper).toBe(mode === 'dark' ? 'rgb(27, 29, 34)' : 'rgb(255, 255, 255)')
        else expect(geometry.paper).toMatch(/\/ 0\.35\)$/)
        // The page reaches the window's edges: no card of its own (macOS 26's window structure).
        expect(geometry.radius).toBe('0px')
        expect(geometry.inset).toBe(0)
        expect(geometry.bottom).toBeCloseTo(14, 0)
        expect(geometry.toolbarPosition).toBe('absolute')
        expect(geometry.toolbarHeight).toBe(52)
        // A toolbar's capsule: meniscus-glass's group. meniscus-glass 0.2.0, as macOS 27 draws it:
        // a toolbar's group is 36 tall, its buttons 36 by 36 (scripts/native-ab).
        expect(geometry.capsuleHeight).toBe(36)
        expect(geometry.logPadding).toBeGreaterThanOrEqual(geometry.footerHeight + 26)
        expect(geometry.htmlWidth).toBe(geometry.viewport)
        if (geometry.opaque === 'true') expect(geometry.filter).toBe('none')
        else {
          // The final glass blurs first, as Apple's clear glass of its size, and keeps its colour
          // and rim; it bends only where the window composites on the GPU.
          expect(geometry.filter).toMatch(new RegExp(`^blur\\(${paneBlur(...geometry.size)}\\) `))
          expect(geometry.refract).toContain('url(')
          expect(geometry.bends).toBe(geometry.gpu === 'true')
        }
        await expect(original).toHaveAttribute('data-event-id', event!)
        stages.push({ mode, width, height, method, geometry })
        await captureViewport(
          app,
          page,
          test.info().outputPath(`frosted-${native.platform}-${mode}-${width}x${height}.png`),
        )
      }
    }
    const count = await page.evaluate(async () => {
      const list = await window.yuki.client.connections()
      if (!list.ok || !list.value[0]) throw Error('Paired identity missing')
      const outbox = await window.yuki.client.outbox(list.value[0].characterId)
      if (!outbox.ok) throw Error(outbox.code)
      return outbox.value.map((item) => ({
        requestId: item.requestId,
        eventId: item.eventId,
        state: item.state,
      }))
    })
    evidence.receipts = count
    expect(count.filter((item) => String(item.eventId) === event)).toHaveLength(1)
    success = true
  } finally {
    await writeFile(
      test.info().outputPath('frosted-workspace.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
    await app.close()
    await rig?.close(success)
  }
})
