import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { resources } from '../../src/shared/locales'
import { expectContainedText } from '../fixtures/contained-text'

// Letting another person put files on one of my computers, or read and take them back (Client
// API 21), through the real
// Settings → This Computer page, with the server's projections and command receipts from
// tests/fixtures/computer-access.tsx. Each case leaves a screenshot and the recorded calls in its
// output directory.
//
// Failure cases, written before the view:
// F1  A server before Client API 21, or a person with no computer and no grant: an empty section.
// F2  The section is not on the page beside the agents' one, or does not say, before anything is
//     granted: which folder files land in, that they stay until the owner deletes them, that the
//     other person sees no other file and runs nothing, that agent access is separate, and that
//     "full access" on the computer comes first and stops everyone while off.
// F3  The computer picker is not the server's list, the person picker is not its candidates, or a
//     person outside them cannot be named by Person ID; the grant can be continued before
//     computer, person, ability and name are set.
// F4  A grant goes out without a confirmation, or the confirmation misses the person, the
//     computer or one of those facts, or the Connector version it needs. "Back" loses the form.
// F5  The grant sends anything but the computer, the person, the name and the one ability chosen,
//     or goes out as a grant of an agent.
// F6  The server refuses (not_found): the reason is not shown in the confirmation, or a changed
//     grant reuses the refused request ID.
// F7  A reply is lost after the server applied the command: the page does not say it is
//     unconfirmed, or sending it again uses another request ID (two effects, not one).
// F8  The owner's list misses the person, the computer, what is allowed or the state; a grant
//     whose computer was removed does not say so or can still be revoked.
// F9  Revoking does not ask first, or does not say that it works at once and that files already
//     received stay; the grant of an agent changes with it; a revoked grant can be revoked again.
// F10 A grant received misses its provider, what is allowed or its state, or offers the owner's
//     controls.
// F11 This computer's Connector is too old for either ability and the section does not say so; or
//     it says so for a new one, for a computer that is not among mine, or still after the update.
// F12 A grant ended from another device stays as it was on the server's refresh hint, or the page
//     reads the server on its own (polling).
// F13 In one of the languages or themes text is cut off or unreadable, a string is missing, or it
//     says 「角色」 or that the other person has a Yuki of their own (one Yuki serves everyone).
// F14 Reading and taking back is granted along with sending, or the other way round; reading and
//     taking are offered as two; the confirmation of one ability states the facts of the other,
//     or keeps silent that every file in the folder can be read, whoever put it there; revoking
//     it says the files already received stay instead of that what was taken cannot be recalled.
interface Calls {
  reads: string[]
  commands: (Record<string, unknown> & { requestId: string; action: string })[]
  agentCommands: unknown[]
  applied: string[]
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: Calls }).__calls)
async function evidence(page: Page, name: string) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((item) => item.effect?.getComputedTiming().iterations !== Infinity)
        .map((item) => item.finished.catch(() => {})),
    ),
  )
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  await writeFile(
    test.info().outputPath(`${name}.json`),
    JSON.stringify(await calls(page), null, 2) + '\n',
  )
}
const open = async (page: Page, query = '') => {
  // Tall enough for the whole page, so a screenshot shows the section with its neighbours.
  await page.setViewportSize({ width: 1000, height: 1900 })
  await page.goto(`http://127.0.0.1:4178/computer-access.html${query}`)
}
const HEADING = '授權他人和我的電腦互傳檔案'
const section = (page: Page) => page.getByRole('region', { name: HEADING, exact: true })
const published = (page: Page) => page.getByRole('region', { name: '我授權的電腦', exact: true })
const grant = (page: Page, id: string) => page.locator(`[data-computer-access="${id}"]`)
const start = async (page: Page) => {
  await section(page).getByRole('button', { name: '授權…' }).click()
  return page.getByRole('dialog')
}
const ACTIVE = 'f0000000-0000-4000-8000-000000000001'
const REMOVED = 'f0000000-0000-4000-8000-000000000002'
const NEW = 'f0000000-0000-4000-8000-000000000009'
const B = 'b0000000-0000-4000-8000-00000000000b'
const C = 'c0000000-0000-4000-8000-00000000000c'
const LAPTOP = 'd0000000-0000-4000-8000-000000000001'
const DESK = 'd0000000-0000-4000-8000-000000000002'
const UNCONFIRMED = '結果尚未確認，再試一次會沿用同一個請求。'
/** What the owner is told, on the page and again before granting. */
const FACTS = [
  'Yuki-Received',
  '看不到其他位置的檔案，也不能執行任何東西',
  '撤銷其中一個不影響另一個',
  '「允許完整訪問本機」要先開啟，關著時誰都傳不了',
]
const SEND = '傳檔案進來'
const TAKE = '讀取和取回檔案'
/** What only one ability means; the other's confirmation leaves it out. */
const OWN_FACTS = {
  receive_files: ['直到你自己刪除', '0.10.12'],
  fetch_files: ['不論是誰放的', '你的 Agent', '0.10.13'],
}
const ability = (dialog: Locator) => dialog.getByRole('combobox', { name: '權限' })

test('F1 no section before Client API 21 or without any computer or grant', async ({ page }) => {
  for (const query of ['?revision=20', '?none=1']) {
    await open(page, query)
    await expect.poll(async () => (await calls(page)).reads).toContain('computer-access')
    await expect(page.getByRole('region', { name: '狀態', exact: true })).toBeVisible()
    await expect(section(page)).toHaveCount(0)
  }
  await evidence(page, 'no-section')
})

test('F2 the section follows the agents’ one and says where files go and what stays closed', async ({
  page,
}) => {
  await open(page)
  await expect(section(page)).toBeVisible()
  const headings = await page.getByRole('heading', { level: 3 }).allTextContents()
  expect(headings.indexOf(HEADING)).toBeGreaterThan(headings.indexOf('授權他人使用我的 Agent'))
  for (const fact of FACTS) await expect(section(page)).toContainText(fact)
  await evidence(page, 'section')
})

test('F3 any of my computers can be opened, to a candidate or a Person ID', async ({ page }) => {
  await open(page)
  const dialog = await start(page)
  const next = dialog.getByRole('button', { name: '繼續', exact: true })
  await expect(next).toBeDisabled()
  const computer = dialog.getByRole('combobox', { name: '電腦' })
  await expect(computer.locator('option')).toHaveText(['請選擇…', 'A 的 MacBook', 'A 的 Mac mini'])
  await computer.selectOption(DESK)
  await expect(dialog.getByRole('textbox', { name: '授權名稱' })).toHaveValue('A 的 Mac mini')
  await expect(next).toBeDisabled()
  const person = dialog.getByRole('combobox', { name: '授權給' })
  await expect(person.locator('option')).toHaveText([
    '請選擇…',
    '成員 B',
    '成員 C',
    '其他人（輸入 Person ID）',
  ])
  await person.selectOption(C)
  await expect(next).toBeDisabled()
  await expect(ability(dialog).locator('option')).toHaveText(['請選擇…', SEND, TAKE])
  await ability(dialog).selectOption({ label: SEND })
  await expect(next).toBeEnabled()
  await evidence(page, 'grant-form')
  await person.selectOption({ label: '其他人（輸入 Person ID）' })
  await expect(next).toBeDisabled()
  await dialog.getByRole('textbox', { name: 'Person ID' }).fill(` ${B} `)
  await expect(next).toBeEnabled()
  await dialog.getByRole('textbox', { name: '授權名稱' }).fill('')
  await expect(next).toBeDisabled()
  await dialog.getByRole('textbox', { name: '授權名稱' }).fill('我的桌機')
  await next.click()
  await expect(
    dialog.getByRole('heading', { name: `讓 ${B} 傳檔案到「A 的 Mac mini」？` }),
  ).toBeVisible()
  await evidence(page, 'grant-typed-person')
  expect((await calls(page)).commands).toEqual([])
})

test('F4 F5 a grant is confirmed with every fact first and opens only this ability', async ({
  page,
}) => {
  await open(page)
  const dialog = await start(page)
  await dialog.getByRole('combobox', { name: '電腦' }).selectOption(LAPTOP)
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(B)
  await ability(dialog).selectOption({ label: SEND })
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await expect(
    dialog.getByRole('heading', { name: '讓 成員 B 傳檔案到「A 的 MacBook」？' }),
  ).toBeVisible()
  const facts = dialog.getByRole('listitem')
  for (const fact of [...FACTS, ...OWN_FACTS.receive_files])
    await expect(facts.filter({ hasText: fact })).toHaveCount(1)
  for (const fact of OWN_FACTS.fetch_files)
    await expect(facts.filter({ hasText: fact })).toHaveCount(0)
  await evidence(page, 'grant-confirm')
  expect((await calls(page)).commands).toEqual([])
  // Back keeps what was chosen.
  await dialog.getByRole('button', { name: '返回', exact: true }).click()
  await expect(dialog.getByRole('combobox', { name: '電腦' })).toHaveValue(LAPTOP)
  await expect(dialog.getByRole('combobox', { name: '授權給' })).toHaveValue(B)
  await expect(ability(dialog)).toHaveValue('receive_files')
  await expect(dialog.getByRole('textbox', { name: '授權名稱' })).toHaveValue('A 的 MacBook')
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(section(page).getByText('已授權。')).toBeVisible()
  await expect(grant(page, NEW).getByText('授權給 成員 B，可用')).toBeVisible()
  const { commands, agentCommands } = await calls(page)
  expect(commands).toEqual([
    {
      action: 'publish',
      deviceId: LAPTOP,
      granteePersonId: B,
      label: 'A 的 MacBook',
      access: 'receive_files',
      requestId: expect.any(String),
    },
  ])
  expect(agentCommands).toEqual([])
  await evidence(page, 'granted')
})

test('F14 reading and taking back is one ability, granted and revoked by itself', async ({
  page,
}) => {
  await open(page)
  const dialog = await start(page)
  await dialog.getByRole('combobox', { name: '電腦' }).selectOption(DESK)
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(B)
  await ability(dialog).selectOption({ label: TAKE })
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await expect(
    dialog.getByRole('heading', { name: '讓 成員 B 從「A 的 Mac mini」讀取和取回檔案？' }),
  ).toBeVisible()
  const facts = dialog.getByRole('listitem')
  for (const fact of [...FACTS, ...OWN_FACTS.fetch_files])
    await expect(facts.filter({ hasText: fact })).toHaveCount(1)
  for (const fact of OWN_FACTS.receive_files)
    await expect(facts.filter({ hasText: fact })).toHaveCount(0)
  await evidence(page, 'grant-confirm-taking')
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const row = grant(page, NEW)
  await expect(row.getByText('權限：讀取和取回「Yuki-Received」裡的檔案')).toBeVisible()
  // The same person's grant to send files to the same computer is another one.
  const sending = grant(page, ACTIVE)
  await expect(sending.getByText('授權給 成員 B，可用')).toBeVisible()
  await evidence(page, 'granted-taking')
  await row.getByRole('button', { name: '撤銷…' }).click()
  await expect(dialog).toContainText('撤銷立刻生效，正在取的檔案會停下')
  await expect(dialog).toContainText('已經取走的檔案收不回來')
  await expect(dialog).not.toContainText('已經收到的檔案會留著')
  await evidence(page, 'revoke-confirm-taking')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(row.getByText('授權給 成員 B，已撤銷')).toBeVisible()
  await expect(sending.getByText('授權給 成員 B，可用')).toBeVisible()
  const { commands, agentCommands } = await calls(page)
  expect(commands).toEqual([
    {
      action: 'publish',
      deviceId: DESK,
      granteePersonId: B,
      label: 'A 的 Mac mini',
      access: 'fetch_files',
      requestId: expect.any(String),
    },
    { action: 'revoke', grantId: NEW, requestId: expect.any(String) },
  ])
  expect(agentCommands).toEqual([])
  await evidence(page, 'revoked-taking')
})

test('F6 a refusal is shown in the confirmation and a changed grant gets a new request ID', async ({
  page,
}) => {
  await open(page, '?refuse=not_found')
  const dialog = await start(page)
  await dialog.getByRole('combobox', { name: '電腦' }).selectOption(LAPTOP)
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(C)
  await ability(dialog).selectOption({ label: SEND })
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(dialog.getByText('找不到這個人，或這台電腦已經不在你名下。')).toBeVisible()
  await evidence(page, 'grant-refused')
  await dialog.getByRole('button', { name: '返回', exact: true }).click()
  await dialog.getByRole('combobox', { name: '授權給' }).selectOption(B)
  await dialog.getByRole('button', { name: '繼續', exact: true }).click()
  await dialog.getByRole('button', { name: '授權', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const { commands } = await calls(page)
  expect(commands).toMatchObject([{ granteePersonId: C }, { granteePersonId: B }])
  expect(commands[1]!.requestId).not.toBe(commands[0]!.requestId)
  await evidence(page, 'grant-after-refusal')
})

test('F7 a lost reply is retried under the same request ID and applied once', async ({ page }) => {
  await open(page, '?lost=1')
  await grant(page, ACTIVE).getByRole('button', { name: '撤銷…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(dialog.getByText(UNCONFIRMED)).toBeVisible()
  await evidence(page, 'revoke-unconfirmed')
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(section(page).getByText('已撤銷。')).toBeVisible()
  const { commands, applied } = await calls(page)
  expect(commands).toHaveLength(2)
  expect(commands[1]).toEqual(commands[0])
  expect(applied).toEqual([commands[0]!.requestId])
  await evidence(page, 'revoke-retried')
})

test('F8 the owner’s list shows the person, computer, what is allowed and the state', async ({
  page,
}) => {
  await open(page)
  await expect(published(page)).toBeVisible()
  const row = grant(page, ACTIVE)
  await expect(row.getByText('桌上的電腦', { exact: true })).toBeVisible()
  await expect(row.getByText('授權給 成員 B，可用')).toBeVisible()
  await expect(row.getByText('電腦：A 的 Mac mini')).toBeVisible()
  await expect(row.getByText('權限：傳檔案到「Yuki-Received」資料夾')).toBeVisible()
  const removed = grant(page, REMOVED)
  await expect(removed.getByText('授權給 成員 C，提供的電腦已移除')).toBeVisible()
  await expect(removed.getByText('電腦：A 的舊筆電')).toBeVisible()
  await expect(removed.getByRole('button')).toHaveCount(0)
  await evidence(page, 'published')
})

test('F9 revoking asks first, says what stays and leaves the grant of an agent alone', async ({
  page,
}) => {
  await open(page)
  const row = grant(page, ACTIVE)
  const agent = page.locator('[data-share]')
  await expect(agent.getByText('授權給 成員 B，可用')).toBeVisible()
  await row.getByRole('button', { name: '撤銷…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '撤銷「桌上的電腦」' })).toBeVisible()
  await expect(dialog).toContainText('撤銷立刻生效，正在傳的檔案會停下')
  await expect(dialog).toContainText('已經收到的檔案會留著')
  await evidence(page, 'revoke-confirm')
  expect((await calls(page)).commands).toEqual([])
  await dialog.getByRole('button', { name: '撤銷', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row.getByText('授權給 成員 B，已撤銷')).toBeVisible()
  await expect(row.getByRole('button')).toHaveCount(0)
  await expect(agent.getByText('授權給 成員 B，可用')).toBeVisible()
  const { commands, agentCommands } = await calls(page)
  expect(commands).toEqual([{ action: 'revoke', grantId: ACTIVE, requestId: expect.any(String) }])
  expect(agentCommands).toEqual([])
  await evidence(page, 'revoked')
})

test('F10 computers opened to me are read-only with provider, what is allowed and state', async ({
  page,
}) => {
  await open(page)
  const received = page.getByRole('region', { name: '別人授權給我的電腦', exact: true })
  await expect(received.getByText('C 的工作站', { exact: true })).toBeVisible()
  await expect(received.getByText('成員 C 授權給你，可用')).toBeVisible()
  await expect(received.getByText('權限：傳檔案到「Yuki-Received」資料夾')).toBeVisible()
  await expect(received.getByRole('button')).toHaveCount(0)
  await evidence(page, 'received')
})

test('F11 only a Connector too old on one of my computers is named, until it is updated', async ({
  page,
}) => {
  const outdated = section(page).getByText(/這台電腦的連接器是/)
  for (const query of ['', '?connector=0.11.0', '?connector=0.10.12&other=1']) {
    await open(page, query)
    await expect(section(page)).toBeVisible()
    await expect(page.getByRole('region', { name: '狀態', exact: true })).toContainText(
      'A 的 MacBook',
    )
    await expect(outdated).toHaveCount(0)
  }
  await open(page, '?connector=0.10.12')
  await expect(outdated).toHaveText(
    '這台電腦的連接器是 0.10.12，更新到 0.10.13 以上，兩種權限才都能用。',
  )
  await evidence(page, 'connector-outdated')
  await page.getByRole('button', { name: '更新連接器，保留原資料' }).click()
  await expect(outdated).toHaveCount(0)
  await evidence(page, 'connector-updated')
})

test('F12 a grant ended elsewhere shows on the server’s refresh hint, never by polling', async ({
  page,
}) => {
  await open(page)
  await expect(grant(page, ACTIVE).getByText('授權給 成員 B，可用')).toBeVisible()
  const reads = async () =>
    (await calls(page)).reads.filter((kind) => kind === 'computer-access').length
  const before = await reads()
  // No hint: the page sends nothing however long it stays open.
  await page.waitForTimeout(1500)
  expect(await reads()).toBe(before)
  await page.evaluate(() =>
    (window as unknown as { __revokedElsewhere(): void }).__revokedElsewhere(),
  )
  await expect(grant(page, ACTIVE).getByText('授權給 成員 B，已撤銷')).toBeVisible()
  expect(await reads()).toBe(before + 1)
  await evidence(page, 'revoked-elsewhere')
})

for (const language of ['zh-Hant', 'zh-Hans', 'en'] as const)
  test(`F13 the section reads whole in ${language}, light and dark`, async ({ page }) => {
    const words = resources[language].computerAccess
    expect(JSON.stringify(words)).not.toMatch(/角色|[對对]方的 Yuki|[Tt]heir Yuki/)
    for (const theme of ['light', 'dark'] as const) {
      await open(page, `?language=${language}&theme=${theme}&connector=0.10.12`)
      const region = page.getByRole('region', { name: words.heading, exact: true })
      await expect(region).toBeVisible()
      await expect(page.locator('#settings-panel')).not.toContainText(/computerAccess|agentShares/)
      // The boxes with padding of their own: a heading is a section's first line, and its glyph
      // box may stand a pixel above the section on Windows without anything being cut off.
      await expectContainedText(page.locator('#settings-panel'))
      for (const row of await page.locator('[data-computer-access]').all())
        await expectContainedText(row)
      await evidence(page, `section-${language}-${theme}`)
      await region.getByRole('button', { name: resources[language].agentShares.publish }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('combobox', { name: words.field.computer }).selectOption(LAPTOP)
      await dialog
        .getByRole('combobox', { name: resources[language].agentShares.field.person })
        .selectOption(B)
      const picker = dialog.getByRole('combobox', { name: words.field.access })
      for (const access of ['receive_files', 'fetch_files'] as const) {
        await picker.selectOption({ label: words.ability[access] })
        await expectContainedText(dialog)
        await dialog
          .getByRole('button', { name: resources[language].agentShares.continue, exact: true })
          .click()
        await expect(dialog.getByRole('listitem')).not.toHaveCount(0)
        await expectContainedText(dialog)
        await evidence(page, `confirm-${access}-${language}-${theme}`)
        await dialog
          .getByRole('button', { name: resources[language].agentShares.back, exact: true })
          .click()
      }
    }
  })
