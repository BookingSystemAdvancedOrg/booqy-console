import { test, expect, type Page } from '@playwright/test'
import { setTheme } from '../lib/ui-audit'
import { fakeSession, stubApi } from '../lib/ui-fixtures'

/**
 * Sliced glass panels (the main panel, both sign-in panels) are drawn from 9
 * pieces. In WebKit the side strips once showed the real wallpaper while the
 * corners showed a filtered copy, and the rows where they meet stepped by 13
 * to 18 grey levels (lighter bands down both sides of the panel). Content is
 * hidden so only the glass is measured; the step across each seam row must
 * stay small. Mirror mode only (WebKit and Firefox, tagged @x).
 */
const SIZES = [{ w: 1440, h: 900 }, { w: 820, h: 1180 }]
const SCENES = [{ name: 'home', path: '/', signedIn: true }, { name: 'login', path: '/', signedIn: false }]
const MAX_STEP = 3

async function open(page: Page, sc: (typeof SCENES)[number], vp: (typeof SIZES)[number], theme: 'light' | 'dark') {
  await page.setViewportSize({ width: vp.w, height: vp.h })
  await setTheme(page, theme)
  if (sc.signedIn) await fakeSession(page)
  await stubApi(page)
  await page.goto(sc.path)
  await page.waitForSelector(sc.signedIn ? '.main h1' : '.auth', { timeout: 30000 })
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.evaluate(() => document.documentElement.setAttribute('data-lg-governor', 'off'))
  await page.waitForTimeout(1200)
}

/** Grey level per pixel of a PNG screenshot, decoded in the page. */
async function greys(page: Page, png: Buffer): Promise<{ w: number; h: number; g: number[] }> {
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + b64
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    const g: number[] = new Array(c.width * c.height)
    for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3
    return { w: c.width, h: c.height, g }
  }, png.toString('base64'))
}

for (const sc of SCENES) for (const vp of SIZES) for (const theme of ['light', 'dark'] as const) {
  test(`glass seams ${sc.name} ${vp.w} ${theme} @x`, async ({ page, browserName }) => {
    // Chromium bends the real backdrop in every piece, so its seams cannot
    // differ; there a ribbon bent by the lens crossing a seam row would count.
    test.skip(browserName === 'chromium', 'mirror mode (WebKit, Firefox) only')
    await open(page, sc, vp, theme)
    const panels = await page.evaluate(() => {
      const out: { cls: string; x: number; y: number; w: number; h: number; K: number }[] = []
      for (const el of document.querySelectorAll<HTMLElement>('[data-lg-shape=sliced]')) {
        const lens = el.querySelector<HTMLElement>(':scope > .lg-lens')
        if (!lens) continue
        // Only the glass: every other child (and text) is hidden.
        for (const k of el.querySelectorAll<HTMLElement>(':scope > :not(.lg-lens)')) k.style.setProperty('visibility', 'hidden', 'important')
        el.style.setProperty('color', 'transparent', 'important')
        const r = el.getBoundingClientRect()
        out.push({ cls: String(el.className).split(' ')[0], x: r.x, y: r.y, w: r.width, h: r.height, K: parseFloat(lens.style.getPropertyValue('--lg-k')) })
      }
      return out
    })
    test.skip(!panels.length, 'no sliced glass in this engine or mode')
    // Anything else on top (fixed bars, launchers) is hidden too.
    await page.addStyleTag({ content: '[data-glass]:not([data-lg-shape=sliced]) { visibility: hidden !important; }' })
    await page.waitForTimeout(150)
    const img = await greys(page, await page.screenshot())
    // Screenshots are in device pixels (Desktop Safari is 2x); panels in CSS px.
    const S = img.w / vp.w
    const at = (x: number, y: number) => img.g[y * img.w + x]
    // Median of the per-pixel change from row y to y + 1 across the band: a
    // seam moves every pixel of the row, a diagonal ribbon edge of the
    // wallpaper only a few, so stripes do not count as a step.
    const step = (x0: number, x1: number, y: number) => {
      const d: number[] = []
      for (let x = Math.ceil(x0); x < Math.floor(x1); x++) d.push(at(x, y + 1) - at(x, y))
      d.sort((a, b) => a - b)
      return Math.abs(d[d.length >> 1])
    }
    const steps: string[] = []
    for (const p of panels) {
      for (const [side, x0, x1] of [['left', (p.x + 3) * S, (p.x + p.K - 3) * S], ['right', (p.x + p.w - p.K + 3) * S, (p.x + p.w - 3) * S]] as const) {
        for (const [edge, seam] of [['top', p.y + p.K], ['bottom', p.y + p.h - p.K]] as const) {
          const y = Math.round(seam * S)
          if (y < 4 || y > img.h - 5) continue
          let worst = 0
          for (let yy = y - 3 * S; yy <= y + 2 * S; yy++) worst = Math.max(worst, step(x0, x1, yy))
          if (worst > MAX_STEP) steps.push(`${p.cls} ${side} ${edge}: ${worst.toFixed(1)} grey levels at y ${y}`)
        }
      }
    }
    expect(steps).toEqual([])
  })
}
