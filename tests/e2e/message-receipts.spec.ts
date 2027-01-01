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
    snapshot(): { reads: string[]; submissions: number }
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
  const measurements = () =>
    page.evaluate(() => (window as unknown as Fixture).regression.snapshot())
  expect((await measurements()).reads).not.toContain('event-request')
  const name = '訊息回執'
  await expect(outgoing.getByRole('button', { name })).toHaveCount(0)
  await incoming.getByRole('button', { name }).click({ timeout: 4500 })
  const detail = page.getByRole('dialog')
  await expect(detail.getByText('本輪狀態未知')).toBeVisible()
  await expect(detail.getByText('The original result remains a separate message')).toBeVisible()
  await expect(detail.getByText('第 2 段 · 結果未知')).toBeVisible()
  await expect(detail.locator('[data-receipt-work]')).toHaveCount(2)
  await expect(detail.locator('[data-receipt-work]')).toHaveText([
    '工作 1 · 已完成',
    '工作 2 · 等待中',
  ])
  const before = await measurements()
  await page.evaluate(() =>
    (window as unknown as Fixture).regression.hint('receipts', { areas: ['computer-access'] }),
  )
  await page.evaluate(() => new Promise(requestAnimationFrame))
  expect((await measurements()).reads.slice(before.reads.length)).not.toContain('event-request')
  for (const locale of ['zh-Hans', 'en', 'zh-Hant']) {
    await page.evaluate(
      (value) => (window as unknown as Fixture).regression.language(value),
      locale,
    )
    await expect(
      detail.getByRole('heading', {
        name: { 'zh-Hans': '消息回执', en: 'Message receipt', 'zh-Hant': '訊息回執' }[locale],
      }),
    ).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath(locale + '.png') })
  }
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).regression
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
    sender.disconnectStreams()
    const article = pb.getByRole('article').filter({ hasText: text })
    await expect(article).toBeVisible()
    const id = await article.getAttribute('data-event-id')
    // The fixture publisher may already have received the same canned reply.
    // Identify this new row on the receiver and check both original receipts against it.
    const reply = pb
      .locator(`article[data-event-id="${id}"] ~ article[data-event-id]`)
      .filter({ has: pb.getByText('Desktop reference reply', { exact: true }) })
    await expect(reply).toBeVisible()
    const output = await reply.getAttribute('data-event-id')
    const local = await pb.evaluate((id) => window.yuki.client.outbox(id), connection.characterId)
    expect(local).toMatchObject({ ok: true, value: [] })
    const originalCalls = receiver.calls.length
    await article.getByRole('button', { name: '訊息回執' }).click({ timeout: 5000 })
    const dialog = pb.getByRole('dialog')
    const result = revision >= 22 ? 'Desktop reference reply' : '目前無法查詢這則訊息的回執。'
    await expect(dialog.getByText(result, { exact: true })).toBeVisible({ timeout: 10000 })
    if (revision >= 22)
      await expect(dialog.locator('[data-receipt-output]')).toHaveAttribute(
        'data-receipt-output',
        output!,
      )
    await pb.screenshot({
      animations: 'disabled',
      path: test.info().outputPath('other-device.png'),
    })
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
    const requestId = sender.calls.find(
      (call) => call.method === 'POST' && call.path === path,
    )?.requestId
    expect(requestId).toBeTruthy()
    await expect(own).toHaveAttribute('data-message-request', requestId!)
    await own.getByRole('button', { name: '訊息回執' }).click()
    await expect(
      pa.getByRole('dialog').getByText('Desktop reference reply', { exact: true }),
    ).toBeVisible()
    await expect(pa.getByRole('dialog').locator('[data-receipt-output]')).toHaveAttribute(
      'data-receipt-output',
      output!,
    )
    await pa.screenshot({
      animations: 'disabled',
      path: test.info().outputPath('original-device.png'),
    })
    expect(
      sender.calls.filter((call) => call.method === 'POST' && call.path === path),
    ).toHaveLength(1)
    await writeFile(
      test.info().outputPath('devices.json'),
      JSON.stringify({ revision, event: id, output, reads }, null, 2),
    )
    if (revision >= 22) {
      const route = '/client/v1/events/' + id + '/request'
      receiver.faults.holdResponses.add(route)
      await article.getByRole('button', { name: '訊息回執' }).click()
      await receiver.waitForHeldResponse(route)
      try {
        const revoked = await fetch(rig.base + '/__test/revoke-device', {
          method: 'POST',
          body: JSON.stringify({ device_id: connection.deviceId }),
        })
        expect(revoked.ok).toBe(true)
        await expect(article).toHaveCount(0, { timeout: 15000 })
      } finally {
        receiver.releaseResponses(route)
      }
      await expect(dialog).toHaveCount(0)
      await expect(pb.getByText('Desktop reference reply', { exact: true })).toHaveCount(0)
      await pb.screenshot({ animations: 'disabled', path: test.info().outputPath('revoked.png') })
    }
    success = true
  } finally {
    sender.releaseResponses('/client/v1/messages')
    await Promise.all([a.close().catch(() => {}), b.close().catch(() => {})])
    await Promise.all([sender.close(), receiver.close()])
    await rig.close(success)
  }
})

test('D3 loading a page keeps unsettled requests without copying older settled history over IPC', async () => {
  const rig = await yukiFixture()
  const desktop = await rig.launch('history')
  let success = false
  try {
    const page = await desktop.firstWindow()
    // Let the first page render before injecting the two local history sizes.
    // Otherwise a partially mounted chat may read the fixture as newly sent items.
    const history = await fetch(rig.base + '/__test/history?count=1', { method: 'POST' })
    expect(history.ok).toBe(true)
    await pairUI(page, rig.base, await rig.code())
    await expect(page.getByRole('article').getByText('歷史訊息 1', { exact: true })).toBeVisible()
    const connection = await currentConnection(page)
    const samples = []
    for (const count of [1, 2048]) {
      // Only this test's isolated profile. A large, unrelated history behind a fixed page.
      const plan = await desktop.evaluate(
        ({ app }, { connection, count }) => {
          const require = process
            .getBuiltinModule('node:module')
            .createRequire(app.getAppPath() + '/package.json')
          const Database = require('better-sqlite3') as typeof import('better-sqlite3')
          const db = new Database(
            require('node:path').join(
              app.getPath('userData'),
              'connections',
              connection.characterId,
              'outbox',
              connection.personId,
              connection.bindingId + '.sqlite3',
            ),
          )
          try {
            const insert = db.prepare(
              "INSERT OR IGNORE INTO requests VALUES(?,?,'hash','result',?,NULL,?)",
            )
            const archived = JSON.stringify({ text: '已完成的訊息' })
            db.transaction(() => {
              for (let event = 1; event <= count; event++)
                insert.run('old-' + event, archived, event, event)
              insert.run('on-page', archived, 3000, 3000)
              db.prepare(
                "INSERT OR IGNORE INTO requests VALUES('issue',?,'hash','result',NULL,'request_conflict',3001)",
              ).run(JSON.stringify({ text: '待處理的訊息' }))
            })()
            return db
              .prepare(
                "EXPLAIN QUERY PLAN SELECT request_id FROM requests WHERE state!='result' ORDER BY created,request_id",
              )
              .all()
          } finally {
            db.close()
          }
        },
        { connection, count },
      )
      const rows = await page.evaluate(async (id) => {
        const page = async (requestId?: string) => {
          const result = await window.yuki.client.outbox(id, { first: 3000, last: 3000, requestId })
          if (!result.ok) throw Error(result.code)
          return result.value.map((item) => item.requestId)
        }
        return {
          outside: await page('old-1'),
          inside: await page('on-page'),
          missing: await page('missing'),
          closed: await page(),
        }
      }, connection.characterId)
      samples.push({ count, rows, plan })
      await writeFile(test.info().outputPath('page.json'), JSON.stringify(samples, null, 2))
      expect(rows.outside).toEqual(['old-1', 'on-page', 'issue'])
      expect(rows.inside).toEqual(['on-page', 'issue'])
      expect(rows.missing).toEqual(rows.inside)
      expect(rows.closed).toEqual(rows.inside)
    }
    success = true
  } finally {
    await desktop.close().catch(() => {})
    await rig.close(success)
  }
})

for (const boundary of ['unknown', 'joint'])
  test(
    'X1 two devices follow the same partial delivery through two server restarts · ' + boundary,
    () => deliveryScenario(boundary),
  )
async function deliveryScenario(boundary: string) {
  test.setTimeout(150000)
  const rig = await yukiFixture()
  const setup = await fetch(rig.base + '/__test/delivery-scenario?boundary=' + boundary, {
    method: 'POST',
  })
  if (!setup.ok) {
    await rig.close(false)
    throw Error('delivery-scenario failed: ' + setup.status)
  }
  const sender = await forwardProxy(rig.base, '/sender')
  const receiver = await forwardProxy(rig.base, '/receiver')
  const a = await rig.launch('delivery-sender')
  const b = await rig.launch('delivery-receiver')
  type Ledger = {
    calls: string[]
    parts: string[]
    event_id: number | null
    permission_id?: string
    joint?: string[]
    web?: string[]
  }
  const read = async () =>
    (await (await fetch(rig.base + '/__test/delivery-facts')).json()) as Ledger
  const timeline: Record<string, Ledger> = {}
  const path = '/client/v1/messages'
  let success = false
  try {
    const pa = await a.firstWindow(),
      pb = await b.firstWindow()
    if (boundary === 'joint') {
      const history = await fetch(rig.base + '/__test/history?count=128', { method: 'POST' })
      expect(history.ok).toBe(true)
    }
    await pairUI(pa, sender.base, await rig.code())
    await pairUI(pb, receiver.base, await rig.code())
    if (boundary === 'joint') {
      const log = pb.getByRole('log', { name: '對話訊息' })
      await expect(pb.getByText('歷史訊息 128', { exact: true })).toBeVisible()
      await expect
        .poll(async () => {
          await log.evaluate((element) => {
            element.scrollTop = 0
          })
          return pb.getByText('歷史訊息 1', { exact: true }).count()
        })
        .toBe(1)
      await log.evaluate((element) => {
        element.scrollTop = element.scrollHeight
      })
      await pb.screenshot({
        animations: 'disabled',
        path: test.info().outputPath('loaded-history.png'),
      })
    }
    sender.faults.holdResponses.add(path)
    const text = '請透過原本的私聊入口傳送這份進度。'
    await pa
      .getByRole('textbox', {
        name: '和 ' + (await activeCharacterName(pa)) + ' 說點什麼',
        exact: true,
      })
      .fill(text)
    await pa.getByRole('button', { name: '送出', exact: true }).click()
    await sender.waitForHeldResponse(path)
    sender.faults.offline = true
    sender.disconnectStreams()
    if (boundary === 'joint') {
      await expect.poll(async () => (await read()).permission_id, { timeout: 30000 }).toBeTruthy()
      timeline.pending = await read()
      await pb.keyboard.press('ControlOrMeta+2')
      const item = pb
        .getByRole('region', { name: '需要你', exact: true })
        .locator('[data-native-request="' + timeline.pending.permission_id + '"]')
      await item.getByRole('button', { name: 'decline', exact: true }).click()
      await expect(pb.getByText('回答已交給 Local Codex。', { exact: true }).first()).toBeVisible()
      await expect(item).toHaveCount(0)
      await pb.screenshot({
        animations: 'disabled',
        path: test.info().outputPath('permission.png'),
      })
      expect((await fetch(rig.base + '/__test/delivery-continue', { method: 'POST' })).ok).toBe(
        true,
      )
      await pb.keyboard.press('ControlOrMeta+1')
    }
    const original = pb.getByRole('article').filter({ hasText: text })
    await expect(original).toBeVisible()
    await original.getByRole('button', { name: '訊息回執' }).click()
    const dialogB = pb.getByRole('dialog'),
      dialogA = pa.getByRole('dialog')
    const partial = ['succeeded', 'succeeded', 'unknown', 'not_sent']
    await expect.poll(async () => (await read()).parts, { timeout: 30000 }).toEqual(partial)
    timeline.before = await read()
    if (boundary === 'joint') {
      expect(timeline.before.web).toEqual(['search', 'fetch', 'evidence_seen'])
      expect(timeline.before.joint).toEqual([
        'queued_before_return',
        'answered_once',
        'plugin_revoked',
        'received_original',
      ])
    }
    expect(timeline.before.calls).toHaveLength(3)
    expect(timeline.before.event_id).toEqual(Number(await original.getAttribute('data-event-id')))
    await expect(dialogB.locator('[data-receipt-work]').first()).toBeVisible()
    for (const index of [1, 2])
      await expect(
        dialogB.getByText('第 ' + index + ' 段 · 已確認送達', { exact: true }),
      ).toBeVisible()
    await expect(dialogB.getByText('第 3 段 · 結果未知', { exact: true })).toBeVisible()
    await pb.screenshot({ animations: 'disabled', path: test.info().outputPath('partial.png') })
    sender.faults.offline = false
    sender.releaseResponses(path)
    const local = pa.getByRole('article').filter({ hasText: text })
    const requestId = sender.calls.find(
      (call) => call.method === 'POST' && call.path === path,
    )?.requestId
    expect(requestId).toBeTruthy()
    await expect(local).toHaveAttribute('data-message-request', requestId!)
    await local.getByRole('button', { name: '訊息回執' }).click()
    await expect(dialogA.getByText('第 3 段 · 結果未知', { exact: true })).toBeVisible()
    // Wait for fresh response bytes on both actual routes, not stale text in a dialog.
    const restart = async () => {
      const peers = [sender, receiver]
      await rig.stop()
      const completed = peers.map((proxy) => proxy.outcomes.length)
      await rig.restart()
      await Promise.all(
        peers.map((proxy, index) =>
          expect
            .poll(
              () =>
                proxy.outcomes
                  .slice(completed[index])
                  .some(
                    (result) =>
                      result.status === 200 &&
                      result.path ===
                        (index === 0
                          ? '/client/v1/requests/' + requestId
                          : '/client/v1/events/' + timeline.before!.event_id + '/request'),
                  ),
              { timeout: 25000 },
            )
            .toBe(true),
        ),
      )
    }
    await restart()
    timeline.restarted = await read()
    expect(timeline.restarted.parts).toEqual(partial)
    expect(timeline.restarted.calls).toEqual(timeline.before.calls)
    expect((await fetch(rig.base + '/__test/delivery-confirm', { method: 'POST' })).ok).toBe(true)
    const done = Array(4).fill('succeeded')
    await expect.poll(async () => (await read()).parts, { timeout: 30000 }).toEqual(done)
    timeline.confirmed = await read()
    expect(timeline.confirmed.calls).toHaveLength(4)
    expect(timeline.confirmed.calls.slice(0, 3)).toEqual(timeline.before.calls)
    for (const [index, page] of [pa, pb].entries()) {
      for (const part of [1, 2, 3, 4])
        await expect(
          page.getByRole('dialog').getByText('第 ' + part + ' 段 · 已確認送達', { exact: true }),
        ).toBeVisible({ timeout: 20000 })
      await page.screenshot({
        animations: 'disabled',
        path: test.info().outputPath('confirmed-' + index + '.png'),
      })
    }
    await restart()
    for (const dialog of [dialogA, dialogB])
      await expect(dialog.getByText('第 4 段 · 已確認送達', { exact: true })).toBeVisible()
    timeline.final = await read()
    expect(timeline.final.parts).toEqual(done)
    expect(timeline.final.calls).toEqual(timeline.confirmed.calls)
    expect(
      sender.calls.filter((call) => call.method === 'POST' && call.path === path),
    ).toHaveLength(1)
    expect(
      receiver.calls.some(
        (call) =>
          call.path.includes('/requests/') || (call.method === 'POST' && call.path === path),
      ),
    ).toBe(false)
    await dialogB.locator('[data-receipt-output]').first().click({ timeout: 3000 })
    await expect(pb.getByRole('article').getByText('第一段', { exact: true })).toBeVisible({
      timeout: 5000,
    })
    await pb.screenshot({ animations: 'disabled', path: test.info().outputPath('destination.png') })
    success = true
  } finally {
    await writeFile(
      test.info().outputPath('http.json'),
      JSON.stringify(
        [sender, receiver].map((proxy) => ({
          streams: proxy.calls.filter((x) => x.path.includes('/stream')).length,
          returned: proxy.outcomes,
        })),
        null,
        2,
      ),
    )
    await writeFile(
      test.info().outputPath('delivery-timeline.json'),
      JSON.stringify(timeline, null, 2),
    )
    sender.releaseResponses(path)
    await Promise.all([a.close().catch(() => {}), b.close().catch(() => {})])
    await Promise.all([sender.close(), receiver.close()])
    await rig.close(success)
  }
}

// Optionally launch another built checkout on the two ends. The profile and its
// real outbox remain the same while the application code is exchanged.
test('D5 reopening the previous queue through upgrade and rollback preserves its UUID', async () => {
  test.setTimeout(120000)
  const { isolatedDesktop } = await import('../fixtures/isolated-desktop')
  const rig = await yukiFixture()
  const proxy = await forwardProxy(rig.base, '/upgrade')
  const previous = process.env.YUKI_DESKTOP_PREVIOUS_ROOT
  const launch = async (appRoot?: string) =>
    (await isolatedDesktop(rig.root, { appRoot })).launch('upgrade')
  let desktop = await launch(previous)
  let success = false
  try {
    let page = await desktop.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const { characterId, conversationId } = await currentConnection(page)
    const marker = '從本機原佇列接續'
    const row = () =>
      page.evaluate(
        async ({ characterId, marker }) => {
          const data = await window.yuki.client.outbox(characterId)
          if (!data.ok) throw Error(data.code)
          const item = data.value.find((item) => item.body.text === marker)
          if (item) return { requestId: item.requestId, state: item.state, eventId: item.eventId }
        },
        { characterId, marker },
      )
    proxy.faults.loseNextSuffix = '/messages'
    await page
      .getByRole('textbox', {
        name: '和 ' + (await activeCharacterName(page)) + ' 說點什麼',
        exact: true,
      })
      .fill(marker)
    await page.getByRole('button', { name: '送出', exact: true }).click()
    await expect.poll(() => proxy.lostStatuses).toEqual([200])
    await expect.poll(async () => (await row())?.state).toBe('submitted')
    const before = await row()
    await desktop.close()
    // Settle the queue before the current build gets its own latest history page.
    const latest = `&before=${Number.MAX_SAFE_INTEGER}`
    proxy.faults.holdResponseSuffixes.add(latest)
    desktop = await launch(process.env.YUKI_DESKTOP_CURRENT_ROOT)
    page = await desktop.firstWindow()
    const own = page.locator('article[data-message-request="' + before!.requestId + '"]')
    await own.getByRole('button', { name: '訊息回執' }).click()
    await expect(page.getByRole('dialog').getByText('狀態未確認', { exact: true })).toBeVisible({
      timeout: 5000,
    })
    const heldHistory = () =>
      [...proxy.held.keys()].find((path) =>
        path.startsWith('/client/v1/conversations/' + conversationId + '/events?'),
      )
    await expect.poll(heldHistory).toBeDefined()
    const history = heldHistory()!
    proxy.faults.holdReceipts = false
    proxy.disconnectStreams()
    const dialog = page.getByRole('dialog')
    const ended = dialog.getByText('本輪已結束', { exact: true })
    await expect(ended).toBeVisible({ timeout: 15000 })
    await expect.poll(async () => (await row())?.state).toBe('result')
    const recovered = await row()
    expect(recovered?.requestId).toBe(before!.requestId)
    await writeFile(
      test.info().outputPath('receipt-before-history.json'),
      JSON.stringify(
        { before, recovered, historyHeld: proxy.held.has(history), open: await dialog.isVisible() },
        null,
        2,
      ),
    )
    proxy.faults.holdResponseSuffixes.delete(latest)
    proxy.releaseResponses(history)
    await expect(own).toHaveAttribute('data-event-id', String(recovered!.eventId))
    await expect(ended).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('recovered.png') })
    await desktop.close()
    desktop = await launch(previous)
    page = await desktop.firstWindow()
    await expect(page.getByRole('article').getByText(marker, { exact: true })).toHaveCount(1)
    const rollback = await row()
    expect(rollback).toEqual(recovered)
    const submissions = proxy.calls.filter(
      (call) => call.path === '/client/v1/messages' && call.method === 'POST',
    )
    expect(submissions).toHaveLength(1)
    await writeFile(
      test.info().outputPath('queue.json'),
      JSON.stringify({ before, recovered, rollback, submissions }, null, 2),
    )
    success = true
  } finally {
    for (const held of proxy.held.keys()) proxy.releaseResponses(held)
    await desktop.close().catch(() => {})
    await proxy.close()
    await rig.close(success)
  }
})

test('D1 one open receipt follows the original offline draft through acceptance and turn completion', async () => {
  test.setTimeout(60000)
  const rig = await yukiFixture()
  const proxy = await forwardProxy(rig.base, '/draft')
  const desktop = await rig.launch('draft')
  let success = false
  try {
    const page = await desktop.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const text = '接續離線草稿'
    const postCount = () =>
      proxy.calls.filter((call) => call.method === 'POST' && call.path === '/client/v1/messages')
        .length
    await page
      .getByRole('textbox', {
        name: '和 ' + (await activeCharacterName(page)) + ' 說點什麼',
        exact: true,
      })
      .fill(text)
    proxy.faults.offline = true
    await page.getByRole('button', { name: '送出', exact: true }).click()
    const message = page.getByRole('article').filter({ hasText: text })
    await message.getByRole('button', { name: '訊息回執' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('連線後送出', { exact: true })).toBeVisible({ timeout: 4000 })
    const requestId = await message.getAttribute('data-message-request')
    expect(requestId).toBeTruthy()
    expect(postCount()).toBe(0)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('offline.png') })
    expect((await fetch(rig.base + '/__test/model-delay/3', { method: 'POST' })).ok).toBe(true)
    proxy.faults.offline = false
    proxy.disconnectStreams()
    await expect(dialog.getByText('本輪處理中', { exact: true })).toBeVisible({ timeout: 12000 })
    await expect(dialog.getByText('已接收', { exact: true })).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('running.png') })
    await expect(dialog.getByText('本輪已結束', { exact: true })).toBeVisible({ timeout: 20000 })
    expect(postCount()).toBe(1)
    await page.keyboard.press('Escape')
    await expect(message).toHaveAttribute('data-message-request', requestId!)
    await message.getByRole('button', { name: '訊息回執' }).click()
    await expect(dialog.getByText('本輪已結束', { exact: true })).toBeVisible()
    expect(postCount()).toBe(1)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('reopened.png') })
    success = true
  } finally {
    await desktop.close().catch(() => {})
    await proxy.close()
    await rig.close(success)
  }
})

// A reachable HTTP endpoint can return during SSE's exponential backoff. Exercise
// that gap with the real main process. Only a new stream can deliver the sync.
test('D3 a verified server read wakes the disconnected subscription', async () => {
  test.slow()
  const rig = await yukiFixture()
  const proxy = await forwardProxy(rig.base, '/recover')
  const app = await rig.launch('read-before-reconnect')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const { characterId } = await currentConnection(page)
    const observed = await page.evaluateHandle((characterId) => {
      const states: string[] = []
      window.yuki.client.onHint((id, kind, data) => {
        if (id !== characterId) return
        if (kind === 'connection') states.push((data as { state: string }).state)
        if (kind === 'sync') states.push(kind)
      })
      return states
    }, characterId)
    const stream = '/client/v1/stream'
    proxy.faults.unavailable.add(stream)
    proxy.disconnectStreams()
    // Fail only the stream. Unrelated offline hints do not prove a stream attempt.
    await expect
      .poll(
        () => proxy.outcomes.filter((r) => r.path.startsWith(stream) && r.status === 503).length,
      )
      .toBeGreaterThanOrEqual(3)
    const before = proxy.calls.length
    proxy.faults.unavailable.delete(stream)
    const recovered = await page.evaluate(async (id) => {
      const read = await window.yuki.client.read(id, { kind: 'me' })
      return read.ok
    }, characterId)
    expect(recovered).toBe(true)
    await expect.poll(() => observed.jsonValue(), { timeout: 5000 }).toContain('sync')
    const calls = proxy.calls.slice(before)
    expect(calls.some((c) => c.path.startsWith(stream))).toBe(true)
    expect(calls.some((c) => c.method === 'POST' && c.path === '/client/v1/messages')).toBe(false)
    await writeFile(
      test.info().outputPath('read-recovery.json'),
      JSON.stringify({ states: await observed.jsonValue(), calls }, null, 2),
    )
    success = true
  } finally {
    await app.close().catch(() => {})
    await proxy.close()
    await rig.close(success)
  }
})
