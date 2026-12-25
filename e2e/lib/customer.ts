import type { Page } from '@playwright/test'

/** "Suspend or offboard" is kept away from the tabs, in the customer's More menu. */
export async function openDanger(page: Page) {
  await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Suspend or offboard' }).or(page.getByRole('button', { name: 'Suspend or offboard' })).first().click()
}
