import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

// Shared agent instances (Client API 18, Yuki #864 #865 #866) through the real Settings view,
// with the server's projections and command receipts from tests/fixtures/agent-shares.tsx.
// Each case leaves a screenshot and the recorded calls in its output directory.
//
// Failure cases, written before the view:
// F1  A server before Client API 18, or a person with no instance and no grant: no panel.
// F2  Only instances on the owner's own computer (isolation none): publishing is not offered;
//     those instances are listed as not shareable, never selectable.
// F3  The publish form lists the group's other members, never the owner; it cannot be sent
//     until instance, group, member and name are chosen.
// F4  The server refuses (share_environment_not_isolated): the reason is shown, the form stays
//     open, and a changed command goes out under a new request ID.
// F5  A reply is lost after the server applied the command: the view says it is unconfirmed,
//     and sending the same command again reuses the request ID (one effect, not two).
// F6  Stopping one run sends that run's operation ID only; an ended or detached run offers no
//     stop; "stop all" appears only while more than one run can be stopped.
// F7  Revoking asks first; "also stop" is sent only when ticked; afterwards the share reads
//     revoked and offers no revoke or stop.
// F8  An owner approval shows the native request with one-time options only and answers by
//     its permission ID; an approval answered elsewhere says so instead of failing silently.
// F9  A share received from another person shows its provider, group, state and scope, with
//     no owner controls; a share ended by an environment change shows that fact.
// F10 (cross review) An approval raised while the page is open does not appear until the
//     window is refocused; or the page reads the server on its own with no hint (polling).
//     The page says approvals are not pushed while it is closed.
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
const heading = (page: Page) => page.getByRole('heading', { name: '共享給群成員', exact: true })
const share = (page: Page, id: string) => page.locator(`[data-share="${id}"]`)
const GRANT = 'e0000000-0000-4000-8000-000000000001'
const ENDED = 'e0000000-0000-4000-8000-000000000002'
const B = 'b0000000-0000-4000-8000-00000000000b'

test('F1 no panel before Client API 18 or without any instance or grant', async ({ page }) => {
  for (const query of ['?revision=17', '?none=1']) {
    await open(page, query)
    await expect.poll(async () => (await calls(page)).reads).toContain('agent-shares')
    await expect(heading(page)).toHaveCount(0)
  }
  await evidence(page, 'no-panel')
})

test('F2 instances on the owner’s own computer are never offered for sharing', async ({ page }) => {
  await open(page, '?host=1')
  await expect(heading(page)).toBeVisible()
  await expect(page.getByText('目前沒有可共享的實例', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: '發布共享…' })).toBeDisabled()
  await evidence(page, 'host-only')
})

test('F3 F4 publishing: members exclude the owner, a refusal keeps the form, a changed command gets a new request ID', async ({
  page,
}) => {
  await open(page, '?refuse=share_environment_not_isolated')
  await page.getByRole('button', { name: '發布共享…' }).click()
  const dialog = page.getByRole('dialog')
  const publish = dialog.getByRole('button', { name: '發布', exact: true })
  await expect(publish).toBeDisabled()
  const instance = dialog.getByRole('combobox', { name: '實例' })
  await expect(instance.locator('option[disabled]')).toHaveText([
    '本機 Claude Code（未隔離，不能共享）',
  ])
  await instance.selectOption('5a1f0000-0000-5000-8000-000000000001')
  await expect(dialog.getByRole('textbox', { name: '共享名稱' })).toHaveValue('容器裡的 Codex')
  const member = dialog.getByRole('combobox', { name: '成員' })
  await expect(member).toBeDisabled()
  await dialog.getByRole('combobox', { name: '群組' }).selectOption({ label: 'qq 群 100200' })
  await expect(member.locator('option')).toHaveText(['請選擇…', '成員 B', '成員 C'])
  await member.selectOption(B)
  await dialog
    .getByRole('textbox', { name: '可寫入的路徑（每行一個）' })
    .fill('/work\n\n /tmp/out ')
  await dialog.getByRole('textbox', { name: '可執行的命令（每行一個）' }).fill('pytest')
  await publish.click()
  await expect(dialog.getByText('這個實例沒有在專用的容器或虛擬機裡執行，不能共享。')).toBeVisible()
  await evidence(page, 'publish-refused')
  await dialog.getByRole('textbox', { name: '共享名稱' }).fill('給 B 的 Codex')
  await publish.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('[data-share]').filter({ hasText: '給 B 的 Codex' })).toBeVisible()
  const sent = (await calls(page)).commands.filter((item) => item.action === 'publish')
  expect(sent).toHaveLength(2)
  expect(sent[0]!.requestId).not.toBe(sent[1]!.requestId)
  expect(sent[1]).toMatchObject({
    instanceId: '5a1f0000-0000-5000-8000-000000000001',
    spaceBindingId: '90000000-0000-4000-8000-000000000001',
    granteePersonId: B,
    label: '給 B 的 Codex',
    scope: { write_paths: ['/work', '/tmp/out'], network: false, commands: ['pytest'] },
  })
  await evidence(page, 'published')
})

test('F5 a lost reply is retried under the same request ID and applied once', async ({ page }) => {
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
  await page.getByRole('button', { name: '撤銷…' }).first().click()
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

test('F6 stopping one run sends only its operation; ended runs offer no stop', async ({ page }) => {
  await open(page)
  const row = share(page, GRANT)
  await expect(row.getByText('3 次運行')).toBeVisible()
  const stops = row.getByRole('button', { name: /^停止 .* 開始的運行$/ })
  await expect(stops).toHaveCount(2)
  await expect(row.getByRole('button', { name: '停止全部運行' })).toBeVisible()
  await stops.first().click()
  await expect(page.getByText('已送出停止請求，結果以原運行的回執為準。')).toBeVisible()
  await expect(stops).toHaveCount(1)
  await expect(row.getByRole('button', { name: '停止全部運行' })).toHaveCount(0)
  const sent = (await calls(page)).commands
  expect(sent).toEqual([
    expect.objectContaining({ action: 'stop', grantId: GRANT, operationId: 'op-running' }),
  ])
  await evidence(page, 'stop-one')
})

test('F7 revoking asks first, sends stop only when ticked, and ends the owner controls', async ({
  page,
}) => {
  await open(page)
  const row = share(page, GRANT)
  await row.getByRole('button', { name: '撤銷…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '撤銷「容器裡的 Codex」' })).toBeVisible()
  await dialog.getByRole('checkbox', { name: '同時停止正在進行的運行' }).check()
  await evidence(page, 'revoke-confirm')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row.getByText('已撤銷', { exact: true })).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
  // The grant's pending approval ended with it.
  await expect(page.locator('[data-share-request]')).toHaveCount(0)
  expect((await calls(page)).commands).toEqual([
    expect.objectContaining({ action: 'revoke', grantId: GRANT, stop: true }),
  ])
  await evidence(page, 'revoked')
})

test('F8 an owner approval offers one-time options and reports an answer made elsewhere', async ({
  page,
}) => {
  await open(page)
  const request = page.locator('[data-share-request]')
  await expect(request.getByText('成員 B 經「容器裡的 Codex」請求使用 edit')).toBeVisible()
  await expect(request.getByRole('button', { name: 'Always allow' })).toHaveCount(0)
  await evidence(page, 'approval')
  await page.evaluate(() =>
    (window as unknown as { __answeredElsewhere(): void }).__answeredElsewhere(),
  )
  await request.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('這項審批已經回覆過。')).toBeVisible()
  await expect(request).toHaveCount(0)
  expect((await calls(page)).commands).toEqual([
    expect.objectContaining({ action: 'answer', permissionId: '41', optionId: 'once' }),
  ])
  await evidence(page, 'approval-elsewhere')
})

test('F9 received shares show their facts without owner controls; ended shares show why', async ({
  page,
}) => {
  await open(page)
  const received = page.locator('[data-received-share]')
  await expect(received.getByText('成員 C 提供，qq 群 100200，可用')).toBeVisible()
  await expect(received.getByText('不可寫入檔案')).toBeVisible()
  await expect(received.getByText('可以聯網')).toBeVisible()
  await expect(received.getByRole('button')).toHaveCount(0)
  const ended = share(page, ENDED)
  await expect(ended.getByText('共享給 成員 C，qq 群 100200，執行環境已變更')).toBeVisible()
  await expect(ended.getByRole('button')).toHaveCount(0)
  await evidence(page, 'received')
})

test('F10 a new approval appears on the server’s refresh hint, never by polling', async ({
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
  await expect(page.getByText('成員 B 經「容器裡的 Codex」請求使用 Bash')).toBeVisible()
  expect((await calls(page)).reads.slice(before)).toEqual(['agent-shares', 'agent-share-requests'])
  await evidence(page, 'approval-pushed')
})
