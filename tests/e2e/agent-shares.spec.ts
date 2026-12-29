import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

// Letting others use my agents (Client API 19, Yuki #913) through the real Settings view, with
// the server's projections and command receipts from tests/fixtures/agent-shares.tsx. Each case
// leaves a screenshot and the recorded calls in its output directory.
//
// Failure cases, written before the view:
// F1  A server before Client API 19 (its 18 shares are bound to groups and scopes), or a person
//     with no instance and no grant: no panel.
// F2  An instance on the owner's own computer is filtered out, marked "not isolated" or makes
//     the page say nothing can be shared: every configured instance must be selectable.
// F3  The person picker is not the server's candidates, or a person outside them cannot be
//     named by Person ID; the grant can be continued before instance, person and name are set.
// F4  A grant goes out without a confirmation, or the confirmation hides a risk: it must name
//     the person and the instance and say that it runs as the owner's system account with full
//     access; reads and writes files, uses the network and runs commands; uses the instance's
//     accounts, MCP and local services; bills usage to the owner; that the working directory is
//     no boundary; and that revoking cannot stop or undo what was done. "Back" keeps the form.
// F5  The grant sends anything but the instance, the person and the name (no group, no scope).
// F6  The server refuses (not_found: the person is unknown or disabled, or the instance is not
//     the owner's): the reason is not shown in the confirmation, or a changed grant reuses the
//     refused request ID.
// F7  A reply is lost after the server applied the command: the view says it is unconfirmed,
//     and sending the same command again reuses the request ID (one effect, not two).
// F8  The owner's list loses the grantee, the state, the latest run or the stop: stopping one
//     run sends that run's operation ID only; ended runs offer no stop; "stop all" appears only
//     while more than one run can be stopped.
// F9  Revoking does not ask first, sends "stop" unticked, or leaves owner controls afterwards.
// F10 An owner approval offers more than one-time options, or an approval answered elsewhere
//     fails silently.
// F11 A grant received from another person is missing its provider, state or agent, or offers
//     owner controls; a grant whose instance was removed does not say so.
// F12 Revision 18's fields still render: group, scope (paths, network, commands), environment,
//     "not shareable", or the group, member, path, network and command fields of the form.
// F13 An approval raised while the page is open does not appear on the server's refresh hint,
//     or the page reads the server on its own (polling). The page says approvals are not pushed.
interface Calls {
  reads: string[]
  commands: (Record<string, unknown> & { requestId: string; action: string })[]
  applied: string[]
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: Calls }).__calls)
async function evidence(page: Page, name: string) {
  const dialog = (await page.getByRole('dialog').count()) > 0
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((item) => item.effect?.getComputedTiming().iterations !== Infinity)
        .map((item) => item.finished.catch(() => {})),
    ),
  )
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: !dialog })
  await writeFile(
    test.info().outputPath(`${name}.json`),
    JSON.stringify(await calls(page), null, 2) + '\n',
  )
}
const open = async (page: Page, query = '') => {
  await page.setViewportSize({ width: 1000, height: 1100 })
  await page.goto(`http://127.0.0.1:4178/agent-shares.html${query}`)
  return page
}
const heading = (page: Page) =>
  page.getByRole('heading', { name: '授權他人使用我的 Agent', exact: true })
const share = (page: Page, id: string) => page.locator(`[data-share="${id}"]`)
const GRANT = 'e0000000-0000-4000-8000-000000000001'
const ENDED = 'e0000000-0000-4000-8000-000000000002'
const NEW = 'e0000000-0000-4000-8000-000000000009'
const B = 'b0000000-0000-4000-8000-00000000000b'
const C = 'c0000000-0000-4000-8000-00000000000c'
const CODEX = '5a1f0000-0000-5000-8000-000000000001'
const CLAUDE = '5a1f0000-0000-5000-8000-000000000003'
const RISKS = [
  '以你的系統帳號執行，預設完全訪問',
  '能讀寫你的檔案、聯網、執行命令',
  '能使用這個實例登入的帳號、MCP 與本機服務',
  '用量算你的',
  '工作目錄不是邊界',
  '撤銷之後，已經做出的改動無法停下或回收',
]

test('F1 no panel before Client API 19 or without any instance or grant', async ({ page }) => {
  for (const query of ['?revision=18', '?none=1']) {
    await open(page, query)
    await expect.poll(async () => (await calls(page)).reads).toContain('agent-shares')
    await expect(heading(page)).toHaveCount(0)
  }
  await evidence(page, 'no-panel')
})

test('F2 F3 every configured instance can be granted, to a candidate or a Person ID', async ({
  page,
}) => {
  await open(page)
  await expect(heading(page)).toBeVisible()
  await page.getByRole('button', { name: '授權…' }).click()
  const dialog = page.getByRole('dialog')
  const next = dialog.getByRole('button', { name: '繼續', exact: true })
  await expect(next).toBeDisabled()
  const instance = dialog.getByRole('combobox', { name: '實例' })
  await expect(instance.locator('option')).toHaveText([
    '請選擇…',
    '本機 Codex · A 的 MacBook',
    '本機 Claude Code · A 的 MacBook',
  ])
  await expect(instance.locator('option[disabled]')).toHaveCount(0)
  await instance.selectOption(CLAUDE)
  await expect(dialog.getByRole('textbox', { name: '授權名稱' })).toHaveValue('本機 Claude Code')
  await expect(next).toBeDisabled()
  const person = dialog.getByRole('combobox', { name: '授權給' })
  await expect(person.locator('option')).toHaveText([
    '請選擇…',
    '成員 B',
    '成員 C',
    '其他人（輸入 Person ID）',
  ])
  await person.selectOption(C)
  await expect(next).toBeEnabled()
  await evidence(page, 'grant-form')
  await person.selectOption({ label: '其他人（輸入 Person ID）' })
  const typed = dialog.getByRole('textbox', { name: 'Person ID' })
  await expect(next).toBeDisabled()
  await typed.fill(` ${B} `)
  await expect(next).toBeEnabled()
  await dialog.getByRole('textbox', { name: '授權名稱' }).fill('')
  await expect(next).toBeDisabled()
  await dialog.getByRole('textbox', { name: '授權名稱' }).fill('給 B 的 Claude')
  await next.click()
  await expect(
    dialog.getByRole('heading', { name: `讓 ${B} 使用「本機 Claude Code」？` }),
  ).toBeVisible()
  await evidence(page, 'grant-typed-person')
  expect((await calls(page)).commands).toEqual([])
})

test('F4 F5 a grant is confirmed with every risk first and sends only instance, person and name', async ({
  page,
}) => {
  await open(page)
  await page.getByRole('button', { name: '授權…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: '實例' }).selectOption(CODEX)
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(B)
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await expect(
    dialog.getByRole('heading', { name: '讓 成員 B 使用「本機 Codex」？' }),
  ).toBeVisible()
  const risks = dialog.getByRole('listitem')
  for (const risk of RISKS) await expect(risks.filter({ hasText: risk })).toHaveCount(1)
  await expect(dialog.getByText('資源審批仍然交給你', { exact: false })).toBeVisible()
  await evidence(page, 'grant-confirm')
  expect((await calls(page)).commands).toEqual([])
  // Back keeps what was chosen.
  await dialog.getByRole('button', { name: '返回', exact: true }).click()
  await expect(dialog.getByRole('combobox', { name: '實例' })).toHaveValue(CODEX)
  await expect(dialog.getByRole('combobox', { name: '授權給' })).toHaveValue(B)
  await expect(dialog.getByRole('textbox', { name: '授權名稱' })).toHaveValue('本機 Codex')
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('已授權。')).toBeVisible()
  await expect(share(page, NEW).getByText('授權給 成員 B，可用')).toBeVisible()
  const sent = (await calls(page)).commands
  expect(sent).toHaveLength(1)
  expect(Object.keys(sent[0]!).sort()).toEqual(
    ['action', 'granteePersonId', 'instanceId', 'label', 'requestId'].sort(),
  )
  expect(sent[0]).toMatchObject({
    action: 'publish',
    instanceId: CODEX,
    granteePersonId: B,
    label: '本機 Codex',
  })
  await evidence(page, 'granted')
})

test('F6 a refusal is shown in the confirmation and a changed grant gets a new request ID', async ({
  page,
}) => {
  await open(page, '?refuse=not_found')
  await page.getByRole('button', { name: '授權…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: '實例' }).selectOption(CODEX)
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(C)
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(dialog.getByText('找不到這個人，或這個實例已不在你的電腦上。')).toBeVisible()
  await expect(
    dialog.getByRole('heading', { name: '讓 成員 C 使用「本機 Codex」？' }),
  ).toBeVisible()
  await evidence(page, 'grant-refused')
  await dialog.getByRole('button', { name: '返回', exact: true }).click()
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(B)
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const sent = (await calls(page)).commands.filter((item) => item.action === 'publish')
  expect(sent).toHaveLength(2)
  expect(sent[0]).toMatchObject({ granteePersonId: C })
  expect(sent[1]).toMatchObject({ granteePersonId: B })
  expect(sent[1]!.requestId).not.toBe(sent[0]!.requestId)
  await evidence(page, 'grant-after-refusal')
})

test('F7 a lost reply is retried under the same request ID and applied once', async ({ page }) => {
  await open(page, '?lost=1')
  const row = share(page, GRANT)
  await row
    .getByRole('button', { name: /^停止 .* 開始的運行$/ })
    .first()
    .click()
  await expect(page.getByText('結果尚未確認，再試一次會沿用同一個請求。')).toBeVisible()
  await evidence(page, 'stop-unconfirmed')
  // The server already applied it, so the refreshed list no longer offers that run; the
  // remaining run's stop is a different command with its own ID.
  const first = (await calls(page)).commands[0]!
  await expect(row.getByRole('button', { name: /^停止 .* 開始的運行$/ })).toHaveCount(1)
  expect(first).toMatchObject({ action: 'stop', operationId: 'op-running' })
  // Revoking, its reply lost too: asking again sends the same request ID, applied once.
  await row.getByRole('button', { name: '撤銷…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(dialog.getByText('結果尚未確認，再試一次會沿用同一個請求。')).toBeVisible()
  await evidence(page, 'revoke-unconfirmed')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const { commands, applied } = await calls(page)
  const revokes = commands.filter((item) => item.action === 'revoke')
  expect(revokes).toHaveLength(2)
  expect(revokes[1]!.requestId).toBe(revokes[0]!.requestId)
  expect(applied.filter((id) => id === revokes[0]!.requestId)).toHaveLength(1)
  await evidence(page, 'revoke-retried')
})

test('F8 the owner’s list shows grantee, state and latest run; stopping one run sends only it', async ({
  page,
}) => {
  await open(page)
  const row = share(page, GRANT)
  await expect(page.getByRole('heading', { name: '我授權出去的', exact: true })).toBeVisible()
  await expect(row.getByText('授權給 成員 B，可用')).toBeVisible()
  await expect(row.getByText('實例：本機 Codex · A 的 MacBook')).toBeVisible()
  await expect(row.getByText(/^最近一次運行：.+/)).toBeVisible()
  await expect(row.getByText('3 次運行')).toBeVisible()
  const stops = row.getByRole('button', { name: /^停止 .* 開始的運行$/ })
  await expect(stops).toHaveCount(2)
  await expect(row.getByRole('button', { name: '停止全部運行' })).toBeVisible()
  await stops.first().click()
  await expect(page.getByText('已送出停止請求，結果以原運行的回執為準。')).toBeVisible()
  await expect(stops).toHaveCount(1)
  await expect(row.getByRole('button', { name: '停止全部運行' })).toHaveCount(0)
  expect((await calls(page)).commands).toEqual([
    expect.objectContaining({ action: 'stop', grantId: GRANT, operationId: 'op-running' }),
  ])
  await evidence(page, 'stop-one')
})

test('F9 revoking asks first, sends stop only when ticked, and ends the owner controls', async ({
  page,
}) => {
  await open(page)
  const row = share(page, GRANT)
  await row.getByRole('button', { name: '撤銷…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '撤銷「給 B 的 Codex」' })).toBeVisible()
  await expect(dialog.getByText('撤銷不會回收已經做出的改動', { exact: false })).toBeVisible()
  await dialog.getByRole('checkbox', { name: '同時停止正在進行的運行' }).check()
  await evidence(page, 'revoke-confirm')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row.getByText('授權給 成員 B，已撤銷')).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
  // The grant's pending approval ended with it.
  await expect(page.locator('[data-share-request]')).toHaveCount(0)
  expect((await calls(page)).commands).toEqual([
    expect.objectContaining({ action: 'revoke', grantId: GRANT, stop: true }),
  ])
  await evidence(page, 'revoked')
})

test('F10 an owner approval offers one-time options and reports an answer made elsewhere', async ({
  page,
}) => {
  await open(page)
  const request = page.locator('[data-share-request]')
  await expect(request.getByText('成員 B 經「給 B 的 Codex」請求使用 edit')).toBeVisible()
  await expect(request.getByRole('button', { name: 'Always allow' })).toHaveCount(0)
  await evidence(page, 'approval')
  await page.evaluate(() =>
    (window as unknown as { __answeredElsewhere(): void }).__answeredElsewhere(),
  )
  await request.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('這個請求已有處理中的回答，無法確認最後的選擇。')).toBeVisible()
  await expect(request).toHaveCount(0)
  expect((await calls(page)).commands).toEqual([
    expect.objectContaining({ action: 'answer', permissionId: '41', optionId: 'once' }),
  ])
  await evidence(page, 'approval-elsewhere')
})

test('F11 grants received are read-only with provider, state and agent; a removed instance says so', async ({
  page,
}) => {
  await open(page)
  await expect(page.getByRole('heading', { name: '別人授權給我的', exact: true })).toBeVisible()
  const received = page.locator('[data-received-share]')
  await expect(received.getByText('成員 C 授權給你，可用')).toBeVisible()
  await expect(received.getByText('Claude Code', { exact: true })).toBeVisible()
  await expect(received.getByRole('button')).toHaveCount(0)
  const ended = share(page, ENDED)
  await expect(ended.getByText('授權給 成員 C，實例已刪除')).toBeVisible()
  await expect(ended.getByText('實例：Claude Code')).toBeVisible()
  await expect(ended.getByText('尚未運行')).toBeVisible()
  await expect(ended.getByRole('button')).toHaveCount(0)
  await evidence(page, 'received')
})

test('F12 revision 18’s group, scope and environment never render', async ({ page }) => {
  await open(page, '?legacy=1')
  await expect(heading(page)).toBeVisible()
  const panel = page.getByTestId('shares')
  for (const text of [
    '/legacy-path',
    'legacy-command',
    '100200',
    'qq 群',
    '群成員',
    '可寫入',
    '聯網',
    '可執行',
    '隔離',
    '專用',
    '執行環境',
    '共享',
  ])
    await expect(panel.getByText(text, { exact: false })).toHaveCount(0)
  await page.getByRole('button', { name: '授權…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox')).toHaveCount(2)
  await expect(dialog.getByRole('textbox')).toHaveCount(1)
  await expect(dialog.getByRole('switch')).toHaveCount(0)
  await expect(dialog.locator('option[disabled]')).toHaveCount(0)
  await evidence(page, 'legacy-fields-hidden')
})

test('F13 a new approval appears on the server’s refresh hint, never by polling', async ({
  page,
}) => {
  await open(page)
  await expect(page.getByText('審批請求不會主動通知你', { exact: false })).toBeVisible()
  await expect(page.locator('[data-share-request]')).toHaveCount(1)
  const before = (await calls(page)).reads.length
  // No hint: the page sends nothing however long it stays open.
  await page.waitForTimeout(1500)
  expect((await calls(page)).reads.length).toBe(before)
  await page.evaluate(() => (window as unknown as { __newApproval(): void }).__newApproval())
  await expect(page.locator('[data-share-request]')).toHaveCount(2)
  await expect(page.getByText('成員 B 經「給 B 的 Codex」請求使用 Bash')).toBeVisible()
  expect((await calls(page)).reads.slice(before)).toEqual(['agent-shares', 'agent-share-requests'])
  await evidence(page, 'approval-pushed')
})

for (const [mode, text] of [
  ['unknown', '結果尚未確認'],
  ['failed', '裝置未接受這次回答。'],
  ['lost', '已回覆。'],
] as const) {
  test('D4 owner answer distinguishes ' + mode, async ({ page }) => {
    await open(page, '?answer=' + mode)
    const request = page.locator('[data-share-request]')
    const button = request.getByRole('button', { name: 'Allow once' })
    await button.click()
    await expect(page.getByText(text, { exact: false })).toBeVisible({ timeout: 4000 })
    if (mode === 'lost') {
      await expect(request).toHaveCount(0)
      expect((await calls(page)).commands).toHaveLength(1)
      expect((await calls(page)).reads).toContain('answer-receipt')
    } else {
      await expect(page.getByText('已回覆。', { exact: true })).toHaveCount(0)
      await button.click()
      await expect.poll(async () => (await calls(page)).commands.length).toBe(2)
      const [first, second] = (await calls(page)).commands
      expect(first!.requestId === second!.requestId).toBe(mode === 'unknown')
    }
    await evidence(page, 'owner-' + mode)
  })
}

for (const hint of ['sync', 'receipts', 'conversation', 'refresh']) {
  test('D3 refresh owner requests on ' + hint, async ({ page }) => {
    await open(page)
    await expect(page.locator('[data-share-request]')).toHaveCount(1)
    const before = (await calls(page)).reads.length
    await page.evaluate(
      (kind) =>
        (window as unknown as { __newApproval(kind: string, data: unknown): void }).__newApproval(
          kind,
          kind === 'refresh' ? { receiptScopes: true } : { areas: ['agent-shares'] },
        ),
      hint,
    )
    if (hint === 'conversation' || hint === 'refresh') {
      await page.evaluate(() => new Promise(requestAnimationFrame))
      expect((await calls(page)).reads.slice(before)).toEqual([])
    } else await expect(page.locator('[data-share-request]')).toHaveCount(2, { timeout: 4000 })
    await evidence(page, 'grant-' + hint)
  })
}
