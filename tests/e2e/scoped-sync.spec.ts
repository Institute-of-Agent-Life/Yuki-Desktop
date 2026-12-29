import type { Home, MemoryPage, OriginalRequest } from '../../src/shared/api'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { currentConnection, pairUI, yukiFixture, waitForAcceptedMessage } from '../fixtures/backend'
import { forwardProxy } from '../fixtures/forward-proxy'
import { sidebar } from '../fixtures/navigation'

type Proxy = Awaited<ReturnType<typeof forwardProxy>>
const home = '/client/v1/home?works=active'
const stream = '/client/v1/stream?works=active'
const disabled = {
  notifyProactive: false,
  notifyWaiting: false,
  notifyCompleted: false,
  notifyHelp: false,
}
const reads = (proxy: Proxy, index: number) =>
  proxy.calls
    .slice(index)
    .filter((call) => call.method === 'GET')
    .map(({ path }) => {
      const endpoint = path.split('?')[0]!.slice('/client/v1/'.length)
      return endpoint.startsWith('conversations/') ? 'events' : endpoint.split('/')[0]!
    })

test('two paired servers recover only missing streams, defer invisible reads, and share equivalent requests', async () => {
  test.setTimeout(120000)
  const first = await yukiFixture()
  const second = await yukiFixture()
  const a = await forwardProxy(first.base, '/one')
  const b = await forwardProxy(second.base, '/two')
  const app = await first.launch('scoped-sync')
  const evidence: Record<string, string[][]> = {}
  try {
    const page = await app.firstWindow()
    await page.evaluate((prefs) => window.yuki.preferences(prefs), disabled)
    await pairUI(page, a.base, await first.code())
    await (await sidebar(page)).getByRole('button', { name: '切換 Yuki', exact: true }).click()
    await page.getByRole('menuitem', { name: '連接另一個 Yuki', exact: true }).click()
    await pairUI(page, b.base, await second.code())
    const { characterId: id, conversationId } = await currentConnection(page)
    const both = [a, b]
    // The renderer acknowledges the marker after all earlier IPC hints. Drain
    // outstanding network responses without making test-only backend reads.
    const settle = async () => {
      await page.evaluate(() => {
        const target = window as Window & { marker?: boolean }
        target.marker = false
        const dispose = window.yuki.client.onHint((_id, kind) => {
          if (kind !== 'marker') return
          target.marker = true
          dispose()
        })
      })

      await expect
        .poll(
          async () => {
            b.replay('marker', {})
            return page.evaluate(() => (window as Window & { marker?: boolean }).marker)
          },
          { timeout: 5000 },
        )
        .toBe(true)
      await expect
        .poll(
          () =>
            both.map((proxy) =>
              proxy.calls
                .filter(
                  (call) =>
                    !call.path.startsWith('/client/v1/stream') && !proxy.completed.has(call),
                )
                .map((call) => call.path.split('?')[0]?.split('/')[3]),
            ),
          { timeout: 5000 },
        )
        .toEqual([[], []])
    }
    await settle()
    const measure = async (name: string, action: () => Promise<unknown> | void) => {
      const offsets = both.map((proxy) => proxy.calls.length)

      await action()
      await settle()
      evidence[name] = both.map((proxy, index) => reads(proxy, offsets[index]!))
      return evidence[name]
    }
    const bothReads = await measure('parallel', async () => {
      const paths = [3, 5].map(
        (limit) => `/client/v1/conversations/${conversationId}/events?limit=${limit}`,
      )
      for (const path of paths) b.faults.holdResponses.add(path)
      const pending = page.evaluate(
        async ({ id, conversationId }) =>
          Promise.all(
            [3, 3, 5].map((limit) =>
              window.yuki.client.read(id, { kind: 'events', conversationId, limit }),
            ),
          ),
        { id, conversationId },
      )
      await Promise.all(paths.map((path) => b.waitForHeldResponse(path)))
      for (const path of paths) b.releaseResponses(path)
      const values = await pending
      expect(values.every((item) => item.ok)).toBe(true)
      expect(values[0]).toEqual(values[1])
    })
    expect.soft(bothReads[1]!.filter((r) => r === 'events')).toHaveLength(2)
    const inactive = await measure('inactive', () => a.replay('refresh', {}))
    expect.soft(inactive.flat()).not.toContain('events')
    const win = await app.browserWindow(page)
    await win.evaluate((w) => w.hide())

    await expect.poll(() => win.evaluate((w) => w.isVisible())).toBe(false)
    const hidden = await measure('hidden', () => b.replay('refresh', {}))
    expect.soft(hidden.flat()).not.toContain('events')
    const active = await measure('visible', async () => {
      const index = b.calls.length
      await app.evaluate(({ app }) => app.emit('activate'))
      await expect.poll(() => page.evaluate(() => window.yuki.windowShown())).toBe(true)
      await expect.poll(() => reads(b, index), { timeout: 8000 }).toContain('events')
    })
    expect.soft(active[1]).toContain('events')
    const work = await measure('disabled notifications', () =>
      a.replay('work', { work_id: randomUUID(), revision: 1 }),
    )
    expect.soft(work[0]).not.toContain('events')
    expect.soft(work[0]).not.toContain('home')
    const network = await page.context().newCDPSession(page)
    await network.send('Network.enable')
    const offline = async (value: boolean) => {
      await network.send('Network.emulateNetworkConditions', {
        offline: value,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(!value)
    }
    await offline(true)
    const live = await measure('transport alive', () => offline(false))
    expect.soft(live.flat()).not.toContain('stream')
    const manual = await measure('one manual', async () => {
      const index = b.calls.length
      const result = await page.evaluate((id) => window.yuki.client.reconnect(id), id)
      expect(result.ok).toBe(true)
      await expect.poll(() => reads(b, index), { timeout: 5000 }).toContain('stream')
    })
    expect.soft(manual[0]).not.toContain('stream')
    await offline(true)
    a.disconnectStreams()
    const dropped = await measure('one interrupted', async () => {
      const index = a.calls.length
      await offline(false)
      await expect.poll(() => reads(a, index), { timeout: 5000 }).toContain('stream')
    })
    expect.soft(dropped[1]).not.toContain('stream')
    expect.soft(dropped[0]!.filter((r) => r === 'meta')).toHaveLength(1)
  } finally {
    await writeFile(test.info().outputPath('scoped-sync.json'), JSON.stringify(evidence, null, 2))
    await app.close()
    await Promise.all([a.close(), b.close()])
    await Promise.all([first.close(true), second.close(true)])
  }
})

test('a newer wake survives a failed notification read and disabled categories stay silent', async () => {
  test.setTimeout(90000)
  const rig = await yukiFixture()
  const proxy = await forwardProxy(rig.base, '/notify')
  const app = await rig.launch('read-notices')
  const samples: Record<string, string[]> = {}
  try {
    const page = await app.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    await app.evaluate(({ BrowserWindow, Notification }) => {
      Notification.isSupported = () => true
      for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => false
      const target = globalThis as typeof globalThis & { notifications: number }
      target.notifications = 0
      Notification.prototype.show = () => {
        target.notifications++
      }
    })
    const shown = () =>
      app.evaluate(
        () => (globalThis as typeof globalThis & { notifications: number }).notifications,
      )
    const win = await app.browserWindow(page)
    await win.evaluate((w) => w.hide())

    await expect.poll(() => win.evaluate((w) => w.isVisible())).toBe(false)
    await expect
      .poll(() => proxy.calls.every((call) => call.path === stream || proxy.completed.has(call)))
      .toBe(true)
    const { characterId: id, conversationId, personId } = await currentConnection(page)
    const main = await page.evaluate(async (id) => {
      const entry = await window.yuki.client.read<Home>(id, { kind: 'home' })
      if (!entry.ok) throw Error(entry.code)
      return entry.value.main
    }, id)
    const offset = proxy.calls.length
    proxy.replay('sync', {
      replacement: true,
      person_id: personId,
      conversations: [main],
      activity: [],
      works: [],
    })
    await expect.poll(() => reads(proxy, offset)).toContain('home')
    await expect
      .poll(() => proxy.calls.slice(offset).every((c) => proxy.completed.has(c)))
      .toBe(true)
    samples.replacement = reads(proxy, offset)
    expect.soft(samples.replacement).not.toContain('events')
    const start = proxy.calls.length
    const work = () => proxy.replay('work', { work_id: randomUUID(), revision: 1 })
    proxy.faults.holdResponses.add(home)
    work()
    await proxy.waitForHeldResponse(home)
    const notice = await page.evaluateHandle(() => ({
      seen: new Promise<void>((resolve) => {
        const dispose = window.yuki.client.onHint((_id, kind) => {
          if (kind === 'conversation') {
            dispose()
            resolve()
          }
        })
      }),
    }))
    proxy.replay('conversation', { conversation_id: conversationId })
    await notice.evaluate(({ seen }) => seen)
    const during = proxy.calls.length
    proxy.releaseResponses(home, true)
    await expect.soft.poll(() => reads(proxy, during), { timeout: 5000 }).toContain('events')
    samples.first = reads(proxy, start)
    expect.soft(reads(proxy, start).slice(0, during - start)).not.toContain('events')
    await page.evaluate(
      (prefs) => window.yuki.preferences({ ...prefs, notifyWaiting: true }),
      disabled,
    )
    proxy.pauseActive(stream)
    await fetch(rig.base + '/__test/work-scenario', { method: 'POST' })
    const beforeSubmission = proxy.calls.length
    const issued = await page.evaluate((id) => window.yuki.client.send(id, '等待中的通知'), id)
    expect(issued.ok).toBe(true)
    await expect
      .poll(async () => {
        const r = await page.evaluate(
          (id) => window.yuki.client.read<{ works: { state: string }[] }>(id, { kind: 'home' }),
          id,
        )
        return r.ok && r.value.works.some((work) => work.state === 'waiting_user')
      })
      .toBe(true)
    const post = proxy.calls.findIndex(
      (call, i) =>
        i >= beforeSubmission && call.path.endsWith('/messages') && call.method === 'POST',
    )
    expect(post).toBeGreaterThan(beforeSubmission)
    samples.post = proxy.calls
      .slice(beforeSubmission, post)
      .map((call) => call.path.split('/')[3]!.split('?')[0]!)
    expect.soft(samples.post.filter((r) => r === 'me')).toHaveLength(1)
    proxy.faults.holdResponses.add(home)
    work()
    await proxy.waitForHeldResponse(home)
    await page.evaluate((prefs) => window.yuki.preferences(prefs), disabled)
    proxy.releaseResponses(home)
    const saved = proxy.calls.length
    await expect
      .poll(() => proxy.calls.every((c) => c.path !== home || proxy.completed.has(c)))
      .toBe(true)
    await page.evaluate(() => window.yuki.preferences({ notifyWaiting: true }))
    work()
    await expect.poll(() => reads(proxy, saved)).toContain('home')
    await expect
      .poll(() =>
        proxy.calls.slice(saved).every((call) => call.path === stream || proxy.completed.has(call)),
      )
      .toBe(true)
    samples.reenabled = reads(proxy, saved)
    expect.soft(await shown()).toBe(0)
    expect.soft(samples.reenabled).not.toContain('events')
    expect.soft(samples.reenabled).not.toContain('character')
  } finally {
    proxy.releaseResponses(home)
    await writeFile(test.info().outputPath('notifications.json'), JSON.stringify(samples, null, 2))
    await app.close()
    await proxy.close()
    await rig.close(true)
  }
})

// A disconnected reader must never see an older page after a newer read won,
// nor recover a page completed after that same device had been revoked.
test('late HTTP responses cannot replace newer offline data or refill a revoked device', async () => {
  test.setTimeout(90000)
  const rig = await yukiFixture({ character: true })
  const proxy = await forwardProxy(rig.base, '/cache')
  const client = await rig.launch('old-read')
  const other = await rig.launch('revoke')
  const evidence: Record<string, unknown> = {}
  try {
    const page = await client.firstWindow()
    const admin = await other.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const { characterId: id, conversationId, deviceId } = await currentConnection(page)
    await pairUI(admin, rig.base, await rig.code())
    const route = `/client/v1/conversations/${conversationId}/events`
    const read = (limit: number) =>
      page.evaluate(
        async ({ id, conversationId, limit }) => {
          const result = await window.yuki.client.read<{ latest_event_id: number }>(id, {
            kind: 'events',
            conversationId,
            limit,
          })
          return result.ok ? result.value.latest_event_id : result.code
        },
        { id, conversationId, limit },
      )
    const held = route + '?limit=3'
    proxy.faults.holdResponses.add(held)
    const unique = route + '?limit=5'
    proxy.faults.holdResponses.add(unique)
    const only = read(5)
    await proxy.waitForHeldResponse(unique)
    const old = read(3)
    await proxy.waitForHeldResponse(held)
    proxy.faults.holdResponses.delete(held)
    const seeded = await fetch(rig.base + '/__test/history?count=1', { method: 'POST' })
    const expected = ((await seeded.json()) as { event_ids: number[] }).event_ids[0]
    await expect(page.locator(`article[data-event-id="${expected}"]`)).toHaveCount(1)
    const latest = await read(3)
    expect(latest).toEqual(expected)
    proxy.releaseResponses(held)
    const earlier = await old
    expect(earlier).not.toEqual(latest)
    proxy.faults.unavailable.add(route)
    proxy.releaseResponses(unique)
    const lone = await only
    evidence.keptUnrelated = (await read(5)) === lone && typeof lone === 'number'
    expect.soft(evidence.keptUnrelated).toBe(true)
    const cached = await read(3)
    evidence.keptLatest = cached === latest
    expect.soft(cached).toBe(latest)
    proxy.faults.unavailable.delete(route)
    // The expanded old fact really disappears on correction. Its 404 must not
    // invalidate a concurrent read of the successful command's own receipt.
    const source = '記憶更正時仍能核對原請求'
    const sent = await page.evaluate(({ id, source }) => window.yuki.client.send(id, source), {
      id,
      source,
    })
    expect(sent.ok).toBe(true)
    await waitForAcceptedMessage(page, id, source)
    expect((await fetch(rig.base + '/__test/character-data', { method: 'POST' })).ok).toBe(true)
    const list = () =>
      page.evaluate(
        (id) => window.yuki.client.read<MemoryPage>(id, { kind: 'memory', about: 'me' }),
        id,
      )
    const initial = await list()
    if (!initial.ok) throw Error(initial.code)
    const fact = initial.value.items[0]!
    const prior = () =>
      page.evaluate(
        ({ id, factId }) => window.yuki.client.read(id, { kind: 'memory-fact', factId }),
        { id, factId: fact.fact_id },
      )
    expect((await prior()).ok).toBe(true)
    const facts = '/client/v1/memory/facts'
    const previousDetail = facts + '/' + fact.fact_id
    const previousList = facts + '?about=me&limit=50'
    const previous = [previousDetail, previousList]
    for (const key of previous) proxy.faults.holdResponses.add(key)
    const inFlight = Promise.all([prior(), list()])
    await Promise.all(previous.map((key) => proxy.waitForHeldResponse(key)))
    for (const key of previous) proxy.faults.holdResponses.delete(key)
    const correction = await page.evaluate(
      ({ id, fact }) =>
        window.yuki.client.characterCommand(id, {
          kind: 'memory',
          factId: fact.fact_id,
          expectedRevision: fact.revision,
          action: 'correct',
          text: '更正後仍可核對',
        }),
      { id, fact },
    )
    if (!correction.ok) throw Error(correction.code)
    expect(correction.value).toMatchObject({ state: 'result', problem: null })
    const original = '/client/v1/requests/' + correction.value.requestId
    proxy.faults.holdResponses.add(original)
    const receipt = page.evaluate(
      ({ id, requestId }) =>
        window.yuki.client.read<OriginalRequest>(id, { kind: 'request', requestId }),
      { id, requestId: correction.value.requestId },
    )
    await proxy.waitForHeldResponse(original)
    expect(await prior()).toMatchObject({ ok: false, code: 'not_found' })
    proxy.releaseResponses(original)
    const checked = await receipt
    evidence.correction = checked.ok ? checked.value.status : checked.code
    expect.soft(checked).toMatchObject({
      ok: true,
      value: { found: true, status: 'succeeded', payload_hash: correction.value.payloadHash },
    })
    for (const key of previous) proxy.releaseResponses(key)
    await inFlight
    for (const key of [previousDetail, facts]) proxy.faults.unavailable.add(key)
    const offlineFacts = await list()
    evidence.noObsoleteList =
      !offlineFacts.ok || !offlineFacts.value.items.some((item) => item.fact_id === fact.fact_id)
    evidence.noObsoleteDetail = !(await prior()).ok
    expect.soft(evidence.noObsoleteList).toBe(true)
    expect.soft(evidence.noObsoleteDetail).toBe(true)
    proxy.faults.unavailable.add(route)
    expect.soft(await read(3)).toBe(latest)
    proxy.faults.unavailable.delete(route)
    const hidden = route + '?limit=4'
    proxy.faults.holdResponses.add(hidden)
    const obsolete = read(4)
    await proxy.waitForHeldResponse(hidden)
    const revoked = await admin.evaluate(
      ({ id, deviceId }) =>
        window.yuki.client.characterCommand(id, { kind: 'device-revoke', deviceId: deviceId! }),
      { id, deviceId },
    )
    expect(revoked).toMatchObject({ ok: true, value: { state: 'result', problem: null } })
    // Let a concurrent authorization failure settle before this genuine 401.
    const profile = '/client/v1/character'
    proxy.faults.holdResponses.add(profile)
    const denied = page.evaluate((id) => window.yuki.client.read(id, { kind: 'character' }), id)
    await proxy.waitForHeldResponse(profile)
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const me = await window.yuki.client.read(id, { kind: 'me' })
          return me.ok ? null : me.code
        }, id),
      )
      .toBe('unauthenticated')
    proxy.releaseResponses(profile)
    const failure = await denied
    evidence.concurrent = failure.ok ? 'unexpected-success' : failure.code
    expect.soft(failure).toMatchObject({ ok: false, code: 'unauthenticated' })
    proxy.releaseResponses(hidden)
    const late = await obsolete
    proxy.faults.unavailable.add(route)
    const unauthorized = await read(4)
    evidence.rejectedLate = typeof late === 'string'
    evidence.cleared = typeof unauthorized === 'string'
    expect.soft(typeof late).toBe('string')
    expect.soft(typeof unauthorized).toBe('string')
  } finally {
    for (const path of proxy.held.keys()) proxy.releaseResponses(path)
    await writeFile(test.info().outputPath('late.json'), JSON.stringify(evidence))
    await Promise.all([client.close(), other.close()])
    await proxy.close()
    await rig.close(true)
  }
})

for (const stage of ['an accepted request read', 'a submitted message awaiting its ACK']) {
  test(`delivery during ${stage} settles the same request before that check returns`, async () => {
    const submitting = stage === 'a submitted message awaiting its ACK'
    test.setTimeout(90000)
    const rig = await yukiFixture()
    const proxy = await forwardProxy(rig.base, '/tail')
    const client = await rig.launch('late-delivery')
    try {
      const page = await client.firstWindow()
      await pairUI(page, proxy.base, await rig.code())
      const { characterId: id } = await currentConnection(page)
      expect((await fetch(rig.base + '/__test/model-delay/2', { method: 'POST' })).ok).toBe(true)
      proxy.pauseActive(stream)
      const text = '同一回執讀取期間投遞完成'
      const post = '/client/v1/messages'
      if (submitting) proxy.faults.holdResponses.add(post)
      const send = await page.evaluate(({ id, text }) => window.yuki.client.send(id, text), {
        id,
        text,
      })
      if (!send.ok) throw Error(send.code)
      const { requestId } = send.value
      const path = submitting ? post : '/client/v1/requests/' + requestId
      let eventId: number
      if (submitting) {
        await proxy.waitForHeldResponse(post)
        eventId = await page.evaluate(
          async ({ id, requestId }) => {
            const receipt = await window.yuki.client.read<{ event_id: number }>(id, {
              kind: 'request',
              requestId,
            })
            if (!receipt.ok) throw Error(receipt.code)
            return receipt.value.event_id
          },
          { id, requestId },
        )
      } else {
        eventId = (await waitForAcceptedMessage(page, id, text)).eventId
        proxy.faults.holdResponses.add(path)
      }
      const checking = page.evaluate(
        ({ id, requestId }) => window.yuki.client.verify(id, requestId),
        { id, requestId },
      )
      await proxy.waitForHeldResponse(path)
      await expect
        .poll(() =>
          page.evaluate(
            async ({ id, eventId }) => {
              const r = await window.yuki.client.read<{ turn?: { state: string } }>(id, {
                kind: 'event-request',
                eventId,
              })
              return r.ok && r.value.turn?.state
            },
            { id, eventId },
          ),
        )
        .toBe('ended')
      const signal = await page.evaluateHandle(() => ({
        seen: new Promise<void>((resolve) => {
          const dispose = window.yuki.client.onHint((_id, kind) => {
            if (kind === 'receipts') {
              dispose()
              resolve()
            }
          })
        }),
      }))
      proxy.replay('receipts', { areas: ['delivery'] })
      await signal.evaluate(({ seen }) => seen)
      proxy.releaseResponses(path)
      const ack = await checking
      const evidence = {
        settled: ack.ok && ack.value.state === 'result',
        sameEvent: ack.ok && ack.value.eventId === eventId,
        checks: proxy.calls.filter((c) => c.path === '/client/v1/requests/' + requestId).length,
        submissions: proxy.calls.filter((c) => c.path.endsWith('/messages') && c.method === 'POST')
          .length,
      }
      await writeFile(test.info().outputPath('accepted.json'), JSON.stringify(evidence))
      expect(evidence).toMatchObject({ settled: true, sameEvent: true, submissions: 1 })
    } finally {
      for (const path of proxy.held.keys()) proxy.releaseResponses(path)
      await client.close()
      await proxy.close()
      await rig.close(true)
    }
  })
}
test('an offline page retries on network recovery while its SSE stays alive', async () => {
  test.setTimeout(60000)
  const rig = await yukiFixture()
  const proxy = await forwardProxy(rig.base, '/latest')
  const app = await rig.launch('last-update')
  try {
    const page = await app.firstWindow()
    await page.evaluate((prefs) => window.yuki.preferences(prefs), disabled)
    await pairUI(page, proxy.base, await rig.code())
    const { conversationId } = await currentConnection(page)
    const route = `/client/v1/conversations/${conversationId}/events`
    await expect(page.locator('article[data-event-id]').first()).toBeVisible()
    const begin = proxy.calls.length
    proxy.faults.unavailable.add(route)
    const inserted = await fetch(rig.base + '/__test/history?count=1', { method: 'POST' })
    const event = ((await inserted.json()) as { event_ids: number[] }).event_ids[0]
    await expect
      .poll(() => proxy.outcomes.some((o) => o.path.startsWith(route) && o.status === 503))
      .toBe(true)
    const network = await page.context().newCDPSession(page)
    await network.send('Network.enable')
    await network.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
    await expect
      .poll(() =>
        proxy.calls.slice(begin).every((c) => c.path === stream || proxy.completed.has(c)),
      )
      .toBe(true)
    const row = page.locator(`article[data-event-id="${event}"]`)
    await expect(row).toHaveCount(0)
    proxy.faults.unavailable.delete(route)
    await network.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await expect.soft(row).toHaveCount(1, { timeout: 6000 })
    const requests = reads(proxy, begin)
    await writeFile(
      test.info().outputPath('last-update.json'),
      JSON.stringify({ requests, visible: await row.count() }),
    )
    expect(requests).not.toContain('stream')
  } finally {
    await app.close()
    await proxy.close()
    await rig.close(true)
  }
})
