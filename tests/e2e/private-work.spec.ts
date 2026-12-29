import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import type { Work } from '../../src/shared/api'
import {
  currentConnection,
  pairUI,
  waitForAcceptedMessage,
  waitForMainEnded,
  yukiFixture,
} from '../fixtures/backend'
import { forwardProxy } from '../fixtures/forward-proxy'
import { navigate } from '../fixtures/navigation'

test('a Work the Host opened for a private request stays out of the chat but in the Works list', async () => {
  test.setTimeout(180_000)
  const rig = await yukiFixture({ richMedia: true }),
    proxy = await forwardProxy(rig.base, '/work-cards'),
    app = await rig.launch('private-work')
  const evidence: Record<string, unknown> = {}
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const connection = await currentConnection(page)
    const box = page.getByRole('textbox', { name: `和 ${connection.name} 說點什麼`, exact: true })
    const send = page.getByRole('button', { name: '送出', exact: true })
    const works = (groups: ('active' | 'ended')[] = ['active', 'ended']) =>
      page.evaluate(
        async ({ id, groups }) => {
          const listed: Work[] = []
          for (const group of groups) {
            const result = await window.yuki.client.read<{ works: Work[] }>(id, {
              kind: 'works',
              group,
              origin: 'all',
            })
            if (!result.ok) throw Error('works unavailable')
            listed.push(...result.value.works)
          }
          return listed
        },
        { id: connection.characterId, groups },
      )

    // The model's first call is a tool other than send, so the Host admits the Work itself.
    await fetch(`${rig.base}/__test/private-execution-scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '排程已查完' }),
    })
    await box.fill('幫我看看排程')
    await send.click()
    await expect(page.getByText('排程已查完', { exact: true })).toBeVisible({ timeout: 30_000 })
    let hosted: Work | undefined
    await expect
      .poll(async () => (hosted = (await works()).find((w) => w.admission === 'host_execution')), {
        timeout: 20_000,
      })
      .toBeTruthy()
    hosted = hosted!
    evidence.hosted = { work_id: hosted.work_id, goal: hosted.goal, admission: hosted.admission }
    // 7: no card for it in the conversation...
    await expect(page.getByRole('heading', { name: hosted.goal, exact: true })).toHaveCount(0)
    // It ends before the next message: since Yuki #829 a direct request that arrives while it is
    // still running is transferred to a Work of its own instead of starting the scripted one.
    await expect
      .poll(async () => (await works(['ended'])).some((w) => w.work_id === hosted!.work_id), {
        timeout: 20_000,
      })
      .toBe(true)

    // ...while a Work started explicitly keeps its card.
    await fetch(`${rig.base}/__test/link-work-scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: '明確開始的工作', text: '明確工作完成' }),
    })
    await box.fill('請開始一項工作')
    await send.click()
    const started = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: '明確開始的工作', exact: true }) })
    await expect(started).toBeVisible({ timeout: 30_000 })
    const explicit = (await works()).find((work) => work.goal === '明確開始的工作')!
    evidence.explicit = { work_id: explicit.work_id, admission: explicit.admission }
    expect(explicit.admission ?? null).toBeNull()
    await expect(page.getByRole('heading', { name: hosted.goal, exact: true })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('private-work-chat.png') })

    // Ordinary messages, activity and local receipts should not refetch a finished card.
    await expect(started.getByText('已完成', { exact: true })).toBeVisible()
    // The main process checks a formerly active Work once for a completion
    // notification. Measure a fresh history mount separately from that transition.
    const fresh = proxy.calls.length
    const began = performance.now()
    await page.reload()
    await expect(box).toBeEditable()
    evidence.reloadToEditableMs = Math.round(performance.now() - began)
    await expect(started.getByText('已完成', { exact: true })).toBeVisible()
    await expect(page.getByText('排程已查完', { exact: true })).toBeVisible()
    const before = proxy.calls.length
    await box.fill('這是另一個問題')
    await send.click()
    await expect(page.getByText('這是另一個問題', { exact: true })).toBeVisible()
    const accepted = await waitForAcceptedMessage(page, connection.characterId, '這是另一個問題')
    await waitForMainEnded(page, connection.characterId, accepted.requestId)
    const details = (from: number, workId: string) =>
      proxy.calls.slice(from).filter((call) => call.path === `/client/v1/works/${workId}`).length
    const reads = {
      hidden: details(fresh, hosted.work_id),
      unrelated: details(before, explicit.work_id),
    }
    evidence.lifetime = {
      hosted: details(0, hosted.work_id),
      explicit: details(0, explicit.work_id),
    }
    evidence.details = reads
    evidence.requests = proxy.calls.slice(fresh).map(({ method, path }) => ({
      method,
      path: new URL(path, proxy.base).pathname,
    }))
    expect(reads).toEqual({ hidden: 0, unrelated: 0 })

    // The Works list still lists it.
    await navigate(page, '工作')
    await expect(page.getByText(hosted.goal, { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    })
    await page.screenshot({ path: test.info().outputPath('private-work-list.png') })
    success = true
  } finally {
    await writeFile(
      test.info().outputPath('private-work.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
    await app.close()
    await proxy.close()
    await rig.close(success)
  }
})
