import { test as setup, expect } from '@playwright/test'
import { existsSync, statSync, mkdirSync } from 'node:fs'
import { operatorLogin } from '../lib/login'

const file = '.auth/operator.json'

setup('operator signs in (TOTP) and saves the session', async ({ page }) => {
  // Reuse a session younger than 12 hours: TOTP codes are single use.
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 12 * 3600_000) return
  mkdirSync('.auth', { recursive: true })
  await operatorLogin(page)
  await expect(page.locator('nav, .sidebar, header').first()).toBeVisible()
  await page.context().storageState({ path: file })
})

/**
 * From the 1st the console opens with last month's AWS cost report, over every
 * page, until this operator has pressed OK (kept per operator, by the API).
 * Read it as a person would, or it covers every page the specs click on.
 */
setup('the monthly cost report opens over the console and OK puts it away', async ({ browser }) => {
  const context = await browser.newContext({ storageState: file })
  const page = await context.newPage()
  const asked = page.waitForResponse((r) => /\/platform\/cost-report$/.test(r.url()) && r.request().method() === 'GET', { timeout: 30_000 })
  await page.goto('/')
  const due = (await (await asked).json()) as { popup?: boolean }
  const report = page.getByRole('dialog', { name: /^AWS costs, / })
  if (due.popup) {
    await expect(report).toBeVisible()
    const seen = page.waitForResponse((r) => /\/platform\/cost-report\//.test(r.url()) && !['GET', 'OPTIONS'].includes(r.request().method()))
    await report.getByRole('button', { name: 'OK' }).click()
    expect((await seen).ok(), 'the API keeps the OK').toBe(true)
  }
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible()
  await page.waitForLoadState('networkidle').catch(() => {})
  await expect(report).toHaveCount(0)
  await context.close()
})
