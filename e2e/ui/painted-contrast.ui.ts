import { test, expect } from '@playwright/test'
import { axeIssues, covered, paintedContrast } from '../lib/painted-contrast'

/** The pixel check may only clear false alarms: really faint text is still a finding. */
const doc = (body: string) => `<!doctype html><html lang="en"><title>t</title><style>body{margin:20px;background:#fff;font:16px sans-serif}</style><main>${body}</main></html>`

test('contrast: faint text stays a finding, text on a painted layer axe cannot see does not', async ({ page }) => {
  await page.setContent(doc('<h1>Contrast</h1><p id="faint" style="color:#aaa">Faint words on white</p>'))
  expect((await axeIssues(page)).map((i) => [i.kind, i.selector])).toEqual([['a11y:color-contrast', '#faint']])
  expect((await paintedContrast(page, '#faint'))!.ratio).toBeCloseTo(2.32, 1)
  // behind an open modal it is out of use; inside the modal it still counts
  await page.setContent(doc('<h1>Contrast</h1><p id="under" style="color:#aaa">Behind the sheet</p><div role="dialog" aria-modal="true" aria-label="Sheet"><p id="inside" style="color:#aaa">Faint in the sheet</p></div>'))
  expect((await axeIssues(page)).map((i) => i.selector)).toEqual(['#inside'])
  // half see-through text is never cleared
  await page.setContent(doc('<h1>Contrast</h1><div style="opacity:.4"><p id="ghost" style="color:#000">Half there</p></div>'))
  expect(await paintedContrast(page, '#ghost')).toBeNull()
  // a dark layer painted by the parent's ::before: the text really reads
  await page.setContent(doc('<style>#box{position:relative;isolation:isolate;padding:8px}#box::before{content:"";position:absolute;inset:0;z-index:-1;background:#1a120e}</style><h1>Contrast</h1><div id="box"><p id="fine" style="color:#fff">Light on dark</p></div>'))
  const fine = await paintedContrast(page, '#fine')
  expect(fine!.ratio).toBeGreaterThan(15)
  expect(await page.locator('#fine').getAttribute('style')).toBe('color:#fff')
})

test('contrast: text under a see-through layer is not covered, text under a solid one is', async ({ page }) => {
  const layer = (bg: string) => doc(`<h1>Contrast</h1><div style="position:relative"><p id="t" style="color:#0006">Faint words</p><div style="position:absolute;inset:0;background:${bg}"></div></div>`)
  await page.setContent(layer('transparent'))
  expect(await covered(page, '#t')).toBe(false)
  await page.setContent(layer('#fff'))
  expect(await covered(page, '#t')).toBe(true)
})
