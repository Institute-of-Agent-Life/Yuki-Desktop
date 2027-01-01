import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

const languages = [
  [
    'zh-Hant',
    '等群組開關變化',
    '等對方回答',
    '戳了戳 Snow',
    '戳了戳你',
    '複製訊息',
    '等待其中一項',
    '最晚',
  ],
  [
    'zh-Hans',
    '等群开关变化',
    '等对方回答',
    '戳了戳 Snow',
    '戳了戳你',
    '复制消息',
    '等待其中一项',
    '最晚',
  ],
  [
    'en',
    'Waiting for the group setting to change',
    'Waiting for the other person to answer',
    'Poked Snow',
    'Poked you',
    'Copy Message',
    'Waiting for any of',
    'at the latest',
  ],
] as const
async function language(page: Page, locale: string) {
  await page.evaluate(
    (value) =>
      (window as unknown as { regression: { language(value: string): void } }).regression.language(
        value,
      ),
    locale,
  )
}
async function save(page: Page, locale: string, values: unknown) {
  await writeFile(test.info().outputPath(locale + '.json'), JSON.stringify(values, null, 2))
  await page.screenshot({ path: test.info().outputPath(locale + '.png'), animations: 'disabled' })
}

test('the original group wait and question appear in both the conversation card and details', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=space-wait')
  await expect(page.getByText('Original terminal step', { exact: true })).toBeVisible()
  for (const [locale, group, question, , , , mode, deadline] of languages) {
    await language(page, locale)
    const lines = page.getByText(group).filter({ hasText: question })
    await expect(lines).toHaveCount(2)
    const [card, detail] = await lines.allTextContents()
    expect(card).toBe(detail)
    expect(card).toContain(mode)
    expect(card).toContain(deadline)
    await save(page, locale, { card, detail })
  }
})

test('a platform gesture shows the real direction and native reaction without a fabricated message', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=interactions')
  const rows = page.getByRole('article')
  await expect(rows).toHaveCount(4)
  for (const [locale, , , incoming, outgoing, copy] of languages) {
    await language(page, locale)
    await expect(rows.nth(0)).toContainText(incoming)
    await expect(rows.nth(1)).toContainText(outgoing)
    await expect(rows.nth(2)).toContainText('**THUMBSUP**')
    await expect(rows.nth(2)).toContainText('#39')
    await expect(rows.nth(3).getByText('poke', { exact: true })).toBeVisible()
    await rows.first().hover()
    await rows.first().getByRole('button', { name: copy }).click()
    const copied = await page.evaluate(() =>
      (window as unknown as { regression: { copied(): string } }).regression.copied(),
    )
    expect(copied).toBe(incoming)
    await save(page, locale, { copied, rows: await rows.allInnerTexts() })
  }
})
