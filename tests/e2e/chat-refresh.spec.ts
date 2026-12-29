import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

type Fixture = Window & {
  regression: {
    snapshot(): { reads: string[] } & Measurements
    advanceChild(): void
    hint(kind: string, data: unknown): void
  }
}

test('a legacy event page keeps the original card without reloading it on unrelated hints', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=historical-work')
  const card = page.getByRole('heading', { name: 'Completed work from the original message' })
  await expect(card).toHaveCount(1)
  const reads = () =>
    page.evaluate(() => (window as unknown as Fixture).regression.snapshot().reads)
  const initial = await reads()
  const read = (kind: string, data: unknown) =>
    page.evaluate(({ kind, data }) => (window as unknown as Fixture).regression.hint(kind, data), {
      kind,
      data,
    })
  await read('activity', {
    conversation_id: 'conversation',
    revision: 2,
    sources: [],
    step_kind: 'tool',
    evidence: 'executing',
  })
  await read('work', { work_id: 'other-work', revision: 1 })
  await read('refresh', {})
  await expect.poll(async () => (await reads()).slice(initial.length)).toContain('me')
  const changed = await reads()
  await read('work', { work_id: 'historical-work', revision: 2 })
  await expect.poll(async () => (await reads()).slice(changed.length)).toContain('work')
  await expect(card).toHaveCount(1)
  const unrelated = changed.slice(initial.length)
  await writeFile(
    test.info().outputPath('legacy-card-reads.json'),
    JSON.stringify(
      { initial, unrelated, matching: (await reads()).slice(changed.length) },
      null,
      2,
    ),
  )
  expect(unrelated).not.toContain('work')
})

type Measurements = { historyReads: string[]; enumerated: number; cardUpdates: string[] }
for (const cards of [1, 25]) {
  test(`targeted hints with ${cards} historical cards touch only the changed work`, async ({
    page,
  }) => {
    await page.goto(
      `http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&cards=${cards}`,
    )
    await expect(
      page.getByRole('heading', { name: `history-${cards - 1}`, exact: true }),
    ).toHaveCount(1)
    const snapshot = () =>
      page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const { historyReads, enumerated, cardUpdates } = (
          window as unknown as Fixture
        ).regression.snapshot()
        return { historyReads, enumerated, cardUpdates }
      })
    const before = await snapshot()
    await page.evaluate(() => {
      const { hint } = (window as unknown as Fixture).regression
      hint('activity', {
        conversation_id: 'conversation',
        evidence: 'executing',
        sources: [],
        step_kind: 'tool',
        revision: 3,
      })
      hint('connector', {})
      hint('conversation', { conversation_id: 'other', revision: 3 })
      hint('work', { work_id: 'history-0', revision: 3 })
      hint('work', { work_id: 'history-0', revision: 3 })
    })
    await expect
      .poll(async () => (await snapshot()).historyReads.length)
      .toBeGreaterThan(before.historyReads.length)
    const after = await snapshot()
    const updates = {
      enumerated: after.enumerated - before.enumerated,
      reads: after.historyReads.slice(before.historyReads.length),
      cardUpdates: after.cardUpdates.slice(before.cardUpdates.length),
    }
    await writeFile(
      test.info().outputPath('incremental.json'),
      JSON.stringify({ cards, initial: before.historyReads, updates }, null, 2),
    )
    expect(updates.reads).toEqual(['history-0'])
    expect(updates.cardUpdates.every((id) => id === 'history-0')).toBe(true)
    expect(updates.enumerated).toBe(0)
  })
}

for (const [kind, data] of [
  ['refresh', {}],
  ['work', { work_id: 'root', revision: 2 }],
  ['sync', { conversations: [], works: [], activity: [] }],
] as const) {
  test(`a child card reaches completion when only ${kind} is received`, async ({ page }) => {
    await page.goto(
      'http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&cards=2&child',
    )
    const child = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: 'history-0' }) })
    await expect(child).toBeVisible()
    const result = await page.evaluate(
      async ({ kind, data }) => {
        const fixture = (window as unknown as Fixture).regression
        const settle = () =>
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        fixture.hint('sync', {
          conversations: [],
          works: [{ work_id: 'root', revision: 1 }],
          activity: [],
        })
        await settle()
        const before = fixture.snapshot().historyReads.length
        fixture.advanceChild()
        fixture.hint(kind, data)
        await settle()
        return fixture.snapshot().historyReads.slice(before)
      },
      { kind, data },
    )
    await writeFile(test.info().outputPath('child-refresh.json'), JSON.stringify({ kind, result }))
    expect(result).toEqual(['history-0'])
    await expect(child.getByText('已完成', { exact: true })).toBeVisible()
  })
}

test('a projected card can end, remain unchanged and reopen while the event revision stays fixed', async ({
  page,
}) => {
  await page.goto(
    'http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&cards=2&child&projected',
  )
  const child = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'history-0' }) })
  await expect(child).toBeVisible()
  const refresh = (changed: boolean) =>
    page.evaluate(async (changed) => {
      const fixture = (window as unknown as Fixture).regression
      const before = fixture.snapshot().historyReads.length
      if (changed) fixture.advanceChild()
      fixture.hint('refresh', {})
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      return fixture.snapshot().historyReads.slice(before)
    }, changed)
  const complete = await refresh(true)
  const unchanged = await refresh(false)
  const reopen = await refresh(true)
  await writeFile(
    test.info().outputPath('projected-card.json'),
    JSON.stringify({ complete, unchanged, reopen }),
  )
  expect({ complete, unchanged, reopen }).toEqual({
    complete: ['history-0'],
    unchanged: [],
    reopen: ['history-0'],
  })
  await expect(child.getByText('已完成', { exact: true })).toHaveCount(0)
})

// C05/C07–12. Chat is the only loaded source for this archived work and file.
// Neither a management-only hint nor an activity update should reread the page,
// the local command palette should keep both results without a global rescan.
for (const cards of [2, 25]) {
  test(`authorized event summaries serve ${cards} cards and original file versions`, async ({
    page,
  }) => {
    await page.goto(
      `http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&child&summaries&cards=${cards}`,
    )
    await expect(
      page.getByRole('heading', { name: `history-${cards - 1}`, exact: true }),
    ).toHaveCount(1)
    const snapshot = () =>
      page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return (window as unknown as Fixture).regression.snapshot()
      })
    const cold = await snapshot()
    await page.evaluate(() => window.dispatchEvent(new Event('yuki:search')))
    const input = page.getByRole('combobox')
    await input.fill('ARCHIVE-result')
    await expect(page.getByRole('option').filter({ hasText: 'archive-result.csv' })).toHaveCount(1)
    await input.fill(`history-${cards - 1}`)
    await expect(page.getByRole('option')).toHaveCount(1)
    const opened = await snapshot()
    await page.evaluate(() => {
      const { hint } = (window as unknown as Fixture).regression
      hint('activity', {
        conversation_id: 'conversation',
        revision: 4,
        evidence: 'executing',
        sources: [],
        step_kind: 'tool',
      })
      hint('refresh', { areas: ['me'] })
    })
    const updated = await snapshot()
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      const fixture = (window as unknown as Fixture).regression
      fixture.advanceChild()
      fixture.hint('refresh', {})
    })
    const child = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: 'history-0' }) })
    await expect(child.getByText('已完成', { exact: true })).toBeVisible()
    const end = await snapshot()
    const measurements = {
      cold: cold.historyReads,
      typing: opened.reads.slice(cold.reads.length),
      updates: updated.reads.slice(opened.reads.length),
      enumerated: updated.enumerated - opened.enumerated,
      changed: end.historyReads.slice(updated.historyReads.length),
    }
    await writeFile(
      test.info().outputPath('chat-summary.json'),
      JSON.stringify(measurements, null, 2),
    )
    expect(measurements.cold).toEqual([])
    expect(measurements.typing).toEqual([])
    expect(measurements.updates).not.toContain('events')
    expect(measurements.updates).toContain('me')
    expect(measurements.enumerated).toBe(0)
    expect(measurements.changed).toEqual([])
  })
}

// A progress update must reach open operation receipts, work details and active
// delegations without re-reading unrelated chat pages or the device directory.
// Generic refresh remains necessary for old servers and for mixed changes.
for (const [view, expected] of [
  ['historical-work', []],
  ['work', ['delegations', 'work', 'steps']],
  ['progress-receipt', ['operation']],
  ['progress-connector', ['operations', 'delegations']],
] as const) {
  test(`agent progress refreshes the readers in ${view}`, async ({ page }) => {
    await page.goto(`http://127.0.0.1:4178/renderer-regressions.html?case=${view}`)
    const reads = () =>
      page.evaluate(() => (window as unknown as Fixture).regression.snapshot().reads)
    if (view === 'work') {
      await page.getByRole('button').filter({ hasText: 'Original active work' }).click()
      await expect(page.getByText('Original terminal step', { exact: true })).toBeVisible()
    }
    if (view === 'historical-work')
      await expect(
        page.getByRole('heading', { name: 'Completed work from the original message' }),
      ).toHaveCount(1)
    await page.waitForFunction(() => !!(window as unknown as Fixture).regression)
    if (expected.length) await expect.poll(reads).toEqual(expect.arrayContaining([...expected]))
    const hint = async (data: unknown) =>
      page.evaluate(async (payload) => {
        const fixture = (window as unknown as Fixture).regression
        const settle = () =>
          new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        await settle()
        const count = fixture.snapshot().reads.length
        fixture.hint('refresh', payload)
        await settle()
        return fixture.snapshot().reads.slice(count)
      }, data)
    const progress = await hint({ scope: 'agent-progress' })
    const legacy = await hint({})
    const unknown = await hint({ scope: 'future-scope' })
    const mixed = await hint({ scope: 'agent-progress', areas: ['me'] })
    await writeFile(
      test.info().outputPath('agent-progress.json'),
      JSON.stringify({ view, progress, legacy, unknown, mixed }, null, 2),
    )
    expect(progress.sort()).toEqual([...expected].sort())
    if (view === 'progress-connector') expect(legacy).toContain('terminals')
    if (view === 'historical-work') {
      for (const calls of [legacy, unknown, mixed])
        expect(calls).toEqual(expect.arrayContaining(['me', 'events', 'character-status']))
    } else {
      expect(legacy).toEqual(expect.arrayContaining([...expected]))
      expect(unknown).toEqual(expect.arrayContaining([...expected]))
      expect(mixed).toEqual(expect.arrayContaining([...expected]))
    }
  })
}

test('a work projection reloads associated cards without rereading account or status', async ({
  page,
}) => {
  await page.goto(
    'http://127.0.0.1:4178/renderer-regressions.html?case=historical-work&child&summaries&cards=2',
  )
  const child = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'history-0' }) })
  await expect(child).toBeVisible()
  const result = await page.evaluate(async () => {
    const fixture = (window as unknown as Fixture).regression
    const settle = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const changes = async (kind: string, data: unknown) => {
      const count = fixture.snapshot().reads.length
      fixture.hint(kind, data)
      await settle()
      return fixture.snapshot().reads.slice(count)
    }
    const activity = { conversation_id: 'another', sources: [], evidence: 'executing' }
    await changes('activity', { ...activity, revision: 1, step_kind: 'model' })
    const step = await changes('activity', { ...activity, revision: 2, step_kind: 'tool' })
    const mixed = await changes('refresh', { scope: 'work', areas: ['me'] })
    fixture.advanceChild()
    const projected = await changes('refresh', { scope: 'work' })
    return { step, mixed, projected }
  })
  await writeFile(test.info().outputPath('scoped-work.json'), JSON.stringify(result))
  await expect(child.getByText('已完成', { exact: true })).toBeVisible()
  expect.soft(result.step).not.toContain('character-status')
  expect(result.mixed).toEqual(expect.arrayContaining(['me', 'events', 'character-status']))
  expect(result.projected).toEqual(expect.arrayContaining(['home', 'events']))
  expect(result.projected).not.toContain('me')
  expect(result.projected).not.toContain('character-status')
})
