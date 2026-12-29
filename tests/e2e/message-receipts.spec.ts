import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { activeCharacterName } from '../fixtures/active-character'
import { currentConnection, pairUI, yukiFixture } from '../fixtures/backend'
import { forwardProxy } from '../fixtures/forward-proxy'

// D1–D3, D5. Fixtures supply server snapshots, not implementation decisions. Test a late
// confirmation with no newer event, a lost original response and missing legacy evidence.
type Fixture = Window & {
  regression: {
    hint(kind: string, data: unknown): void
    snapshot(): { reads: string[]; submissions: unknown[] }
    delivery(settled: boolean): void
    language(locale: string): void
  }
}

test('D1 D3 original details keep confirmed output alongside uncertainty and read late facts', async ({
  page,
}) => {
  await page.goto(
    'http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&receipt=unknown',
  )
  const incoming = page.locator('article[data-event-id="31"]')
  const outgoing = page.locator('article[data-event-id="32"]')
  await expect(incoming).toBeVisible()
  const measurements = () => page.evaluate(() => (window as Fixture).regression.snapshot())
  expect((await measurements()).reads).not.toContain('event-request')
  const name = '訊息回執'
  await expect(outgoing.getByRole('button', { name })).toHaveCount(0)
  await incoming.getByRole('button', { name }).click({ timeout: 4500 })
  const detail = page.getByRole('dialog')
  await expect(detail.getByText('本輪狀態未知')).toBeVisible()
  await expect(detail.getByText('The original result remains a separate message')).toBeVisible()
  await expect(detail.getByText('第 2 段 · 結果未知')).toBeVisible()
  await expect(detail.locator('[data-receipt-work]')).toHaveCount(2)
  const before = await measurements()
  await page.evaluate(() =>
    (window as Fixture).regression.hint('receipts', { areas: ['computer-access'] }),
  )
  await page.evaluate(() => new Promise(requestAnimationFrame))
  expect((await measurements()).reads.slice(before.reads.length)).not.toContain('event-request')
  for (const locale of ['zh-Hans', 'en', 'zh-Hant']) {
    await page.evaluate((value) => (window as Fixture).regression.language(value), locale)
    await expect(
      detail.getByRole('heading', {
        name: { 'zh-Hans': '消息回执', en: 'Message receipt', 'zh-Hant': '訊息回執' }[locale],
      }),
    ).toBeVisible()
    await page.screenshot({ path: test.info().outputPath(locale + '.png') })
  }
  await page.evaluate(() => {
    const fixture = (window as Fixture).regression
    fixture.delivery(true)
    fixture.hint('receipts', { areas: ['delivery', 'approvals'] })
  })
  await expect(detail.getByText('第 2 段 · 已確認送達')).toBeVisible()
  await expect(detail.getByText('本輪已結束')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(detail).toHaveCount(0)
  const after = await measurements()
  expect(after.submissions).toEqual(before.submissions)
  await writeFile(
    test.info().outputPath('delivery.json'),
    JSON.stringify({ before, after }, null, 2),
  )
})

test('D2 D5 fresh device reads the original receipt only through its own history after sender lost ACK', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture()
  const sender = await forwardProxy(rig.base, '/sender')
  const receiver = await forwardProxy(rig.base, '/receiver')
  const a = await rig.launch('sender')
  const b = await rig.launch('receiver')
  let success = false
  try {
    const pa = await a.firstWindow(),
      pb = await b.firstWindow()
    await pairUI(pa, sender.base, await rig.code())
    await pairUI(pb, receiver.base, await rig.code())
    const connection = await currentConnection(pb)
    const revision = await pb.evaluate(async (id) => {
      const result = await window.yuki.client.serverInfo(id)
      if (!result.ok) throw Error(result.code)
      return result.value.api_revision
    }, connection.characterId)
    const path = '/client/v1/messages'
    sender.faults.holdResponses.add(path)
    const text = '原始輸入只由第一台送出'
    await pa
      .getByRole('textbox', {
        name: '和 ' + (await activeCharacterName(pa)) + ' 說點什麼',
        exact: true,
      })
      .fill(text)
    await pa.getByRole('button', { name: '送出', exact: true }).click()
    await sender.waitForHeldResponse(path)
    sender.faults.offline = true
    const article = pb.getByRole('article').filter({ hasText: text })
    await expect(article).toBeVisible()
    const id = await article.getAttribute('data-event-id')
    await expect(pb.getByText('Desktop reference reply', { exact: true })).toBeVisible()
    const local = await pb.evaluate((id) => window.yuki.client.outbox(id), connection.characterId)
    expect(local).toMatchObject({ ok: true, value: [] })
    const originalCalls = receiver.calls.length
    await article.getByRole('button', { name: '訊息回執' }).click({ timeout: 5000 })
    const dialog = pb.getByRole('dialog')
    const result = revision >= 22 ? 'Desktop reference reply' : '目前無法查詢這則訊息的回執。'
    await expect(dialog.getByText(result, { exact: true })).toBeVisible({ timeout: 10000 })
    await pb.screenshot({ path: test.info().outputPath('other-device.png') })
    const reads = receiver.calls.slice(originalCalls)
    expect(reads.every((call) => call.method === 'GET')).toBe(true)
    expect(reads.some((call) => call.path.endsWith('/events/' + id + '/request'))).toBe(
      revision >= 22,
    )
    expect(reads.some((call) => call.path.includes('/requests/'))).toBe(false)
    await pb.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    sender.faults.offline = false
    sender.releaseResponses(path)
    const own = pa.getByRole('article').filter({ hasText: text })
    await expect(own).toHaveAttribute('data-event-id', id!)
    await expect(own).toHaveAttribute('data-message-request', /.+/)
    await own.getByRole('button', { name: '訊息回執' }).click()
    await expect(
      pa.getByRole('dialog').getByText('Desktop reference reply', { exact: true }),
    ).toBeVisible()
    await pa.screenshot({ path: test.info().outputPath('original-device.png') })
    expect(
      sender.calls.filter((call) => call.method === 'POST' && call.path === path),
    ).toHaveLength(1)
    await writeFile(
      test.info().outputPath('devices.json'),
      JSON.stringify({ revision, event: id, reads }, null, 2),
    )
    success = true
  } finally {
    sender.releaseResponses('/client/v1/messages')
    await Promise.all([a.close().catch(() => {}), b.close().catch(() => {})])
    await Promise.all([sender.close(), receiver.close()])
    await rig.close(success)
  }
})
