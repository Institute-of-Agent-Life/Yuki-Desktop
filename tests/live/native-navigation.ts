import type { Page } from '@playwright/test'
import { navigate, category } from '../fixtures/navigation'

export async function agents(page: Page) {
  await navigate(page, '設定')
  await category(page, '這台電腦').click()
}
