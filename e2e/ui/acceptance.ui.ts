import { test, expect, type Locator, type Page } from '@playwright/test'
import { setTheme } from '../lib/ui-audit'
import { paintedContrast } from '../lib/painted-contrast'
import { fakeSession, stubApi } from '../lib/ui-fixtures'

/** Faults found while accepting the release of 25 December 2026. */
async function open(page: Page, path: string, theme: 'light' | 'dark', width = 1440, height = 900) {
  await page.setViewportSize({ width, height })
  await setTheme(page, theme)
  await fakeSession(page)
  await stubApi(page)
  await page.goto(path)
  await page.waitForSelector('h1')
  await page.waitForLoadState('networkidle').catch(() => {})
}

/** Contrast between two spots of an element, as painted (fractions of its box). */
async function spots(page: Page, el: Locator, a: [number, number], b: [number, number]) {
  const png = (await el.screenshot()).toString('base64')
  return page.evaluate(async ({ png, a, b }) => {
    const img = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }))
    const c = document.createElement('canvas')
    c.width = img.width; c.height = img.height
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0)
    const lum = ([x, y]: number[]) => {
      const [r, gr, bl] = [...g.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * gr + 0.0722 * bl
    }
    const [m, n] = [lum(a), lum(b)]
    return (Math.max(m, n) + 0.05) / (Math.min(m, n) + 0.05)
  }, { png, a, b })
}

for (const theme of ['light', 'dark'] as const) {
  // small text over smoked glass: sand on its own tint was 3.4:1 in light
  test(`the DEV badge on the sign-in page reads, ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await setTheme(page, theme)
    await stubApi(page)
    await page.goto('/')
    await page.waitForSelector('.auth')
    await page.waitForTimeout(800)
    expect((await paintedContrast(page, '.auth__brand .env'))!.ratio).toBeGreaterThanOrEqual(4.5)
  })

  // the checkbox tick's rotated, scaled-to-0 border leaked into the knob and hid it
  test(`the "Include inactive customers" switch shows, off and on, ${theme}`, async ({ page }) => {
    await open(page, '/finance', theme)
    const toggle = page.getByLabel('Include inactive customers')
    await expect(toggle).toBeVisible()
    // knob on the left against the track on the right
    expect(await spots(page, toggle, [0.3, 0.5], [0.8, 0.5]), 'off: knob against track').toBeGreaterThanOrEqual(3)
    await toggle.click()
    await expect(toggle).toBeChecked()
    await page.waitForTimeout(400)
    expect(await spots(page, toggle, [0.7, 0.5], [0.2, 0.5]), 'on: knob against track').toBeGreaterThanOrEqual(3)
  })
}

test('new customer: terms and collection read as two questions', async ({ page }) => {
  await open(page, '/tenants/new', 'light')
  const next = page.locator('.step--open .step__done').first()
  await page.getByLabel('Restaurant / brand name').fill('Prov')
  await next.click()
  await page.getByLabel('Owner full name').fill('Test Owner')
  await page.getByLabel(/^Owner business email/).fill('owner@example.test')
  await next.click()
  const card = (name: string) => page.locator('.choice', { hasText: name }).first().boundingBox()
  const [trial, subscription, byCard] = [await card('Try-out period'), await card('3 months'), await card('Card (automatic)')]
  const inside = subscription!.y - (trial!.y + trial!.height)
  expect(byCard!.y - (subscription!.y + subscription!.height)).toBeGreaterThanOrEqual(inside * 2)
})

for (const width of [320, 360, 390]) {
  test(`finance: "Unit economics" and its hint never overlap, ${width}`, async ({ page }) => {
    await open(page, '/finance', 'light', width, 844)
    const text = (cls: string) => page.locator(`.ds-acc-head ${cls}`).first().evaluate((el) => {
      const r = document.createRange()
      r.selectNodeContents(el)
      const b = r.getBoundingClientRect()
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }
    })
    const [title, meta] = [await text('.ds-acc-title'), await text('.ds-acc-meta')]
    expect(title.bottom <= meta.top + 1 || title.right <= meta.left).toBe(true)
  })
}

test('finance: a customer hint too long for its field ends with dots, 1440', async ({ page }) => {
  await open(page, '/finance', 'light')
  const field = page.getByLabel('Filter by customer')
  await expect(field).toBeVisible()
  // on the field itself: set on ::placeholder alone, Chromium and Safari still cut in a word
  expect(await field.evaluate((e) => getComputedStyle(e).textOverflow)).toBe('ellipsis')
})

for (const width of [320, 360, 390, 760]) {
  test(`payments on a phone: month, status and search are there and work, ${width}`, async ({ page }) => {
    await open(page, '/finance', 'light', width, 844)
    await page.getByRole('tab', { name: 'Payments' }).or(page.getByRole('button', { name: 'Payments', exact: true })).first().click()
    const status = page.getByRole('group', { name: 'Status' })
    await expect(status).toBeVisible()
    await expect(page.getByLabel('Filter invoices by customer')).toBeVisible()
    // every status inside the row, none cut or on top of the next
    const boxes = await status.getByRole('button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, cut: b.scrollWidth > b.clientWidth + 1 } }))
    expect(boxes).toHaveLength(4)
    boxes.forEach((b, i) => {
      expect(b.cut).toBe(false)
      expect(b.r).toBeLessThanOrEqual(width)
      if (i > 0) expect(b.l).toBeGreaterThanOrEqual(boxes[i - 1].r - 1 - (b.t > boxes[i - 1].t + 1 ? width : 0))
    })
    const asked = page.waitForRequest((r) => /finance\/invoices/.test(r.url()) && /status=overdue/.test(r.url()))
    await status.getByRole('button', { name: /^Overdue/ }).click()
    await asked
    const month = page.getByRole('group', { name: 'Month', exact: true })
    const before = await month.textContent()
    await month.getByRole('button', { name: 'Previous month' }).click()
    await expect(month).not.toHaveText(before!)
  })
}
