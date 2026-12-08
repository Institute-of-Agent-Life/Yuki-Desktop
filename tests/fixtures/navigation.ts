import { expect, type Page } from '@playwright/test'

export async function sidebar(page: Page) {
  const toggle = page.getByRole('button', { name: '側邊欄', exact: true })
  await expect(toggle).toBeVisible()
  const navigation = page.getByRole('navigation', { name: '主要導覽', exact: true })
  // A closing overlay stays visible while it slides out; the toggle carries its actual state.
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(navigation).toBeVisible()
  return navigation
}

export async function navigate(page: Page, name: string | RegExp) {
  await (await sidebar(page)).getByRole('button', { name, exact: true }).click()
}

/** A category of the settings' sidebar (a row of the navigation named 設定分類), by its name. */
export function category(page: Page, name: string | RegExp) {
  return page
    .getByRole('navigation', { name: /^(設定分類|设置分类|Settings Categories)$/ })
    .getByRole('button', { name, exact: typeof name === 'string' })
}
