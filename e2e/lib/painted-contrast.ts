/**
 * axe reads colours from the CSS, so behind glass and lacquer it takes the wrong
 * layer: it measured the dark "New customer" button 2.7:1 (painted: 16:1) and
 * the sign-in panel's light text 1.1:1 (painted: 9:1). So every contrast finding
 * is measured again on the pixels: the text's own colour against what is really
 * painted behind each letter. It stays a finding unless the pixels prove it wrong
 * (or an open modal has put the text out of use).
 */
import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { axeIssues as cssIssues, type Issue } from './ui-audit'

const RULE = 'a11y:color-contrast'

export async function axeIssues(page: Page, exclude: string[] = []): Promise<Issue[]> {
  const issues = await cssIssues(page, exclude)
  if (!issues.some((i) => i.kind === RULE)) return issues
  let builder = new AxeBuilder({ page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]['page'] }).withRules(['color-contrast'])
  for (const e of exclude) builder = builder.exclude(e)
  const nodes = (await builder.analyze()).violations.flatMap((v) => v.nodes)
  const real: Issue[] = []
  for (const n of nodes) {
    const selector = n.target.join(' ')
    if (n.target.length === 1 && typeof n.target[0] === 'string' && (await behindModal(page, n.target[0]))) continue
    const m = n.target.length === 1 && typeof n.target[0] === 'string' ? await paintedContrast(page, n.target[0]) : null
    if (!m && n.target.length === 1 && typeof n.target[0] === 'string' && (await covered(page, n.target[0]))) continue
    if (!m) real.push({ kind: RULE, severity: 'medium', message: 'Low contrast by axe, not measurable on the pixels', selector })
    else if (m.ratio < m.need) real.push({ kind: RULE, severity: 'medium', message: `Painted contrast ${m.ratio.toFixed(2)}:1, needs ${m.need}:1`, selector })
  }
  return [...issues.filter((i) => i.kind !== RULE), ...real]
}

/** Dimmed page text behind an open modal is not in use (WCAG 1.4.3: inactive), and the sheet covers it. */
function behindModal(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().evaluate((e) =>
    Array.from(document.querySelectorAll('[aria-modal="true"]')).some((m) => m.checkVisibility()) && !e.closest('[aria-modal="true"], [role="listbox"]'))
}

/**
 * Nothing of the text shows: another layer (the help panel) lies over every part
 * of it, and hiding the text changes no pixel. A see-through layer (a link
 * stretched over a card) is on top too, but the text still shows: not covered.
 */
export async function covered(page: Page, selector: string): Promise<boolean> {
  const el = page.locator(selector).first()
  const under = await el.evaluate((e) => {
    const r = e.getBoundingClientRect()
    return [0.05, 0.25, 0.5, 0.75, 0.95].every((fx) => [0.1, 0.5, 0.9].every((fy) => {
      const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy)
      return !!top && !top.contains(e) && !e.contains(top)
    }))
  })
  if (!under) return false
  const shown = await page.screenshot()
  const undo = await el.evaluateHandle((e) => {
    const before = e.getAttribute('style')
    ;(e as HTMLElement).style.setProperty('transition', 'none', 'important')
    ;(e as HTMLElement).style.setProperty('visibility', 'hidden', 'important')
    return () => { if (before === null) e.removeAttribute('style'); else e.setAttribute('style', before) }
  })
  const bare = await page.screenshot()
  await undo.evaluate((put) => put())
  return shown.equals(bare)
}

/**
 * The text's contrast on the screen, or null when it cannot be told (see-through
 * text, off screen, nothing painted). Counts the 5 % worst spot under the letters.
 */
export async function paintedContrast(page: Page, selector: string): Promise<{ ratio: number; need: number } | null> {
  const el = page.locator(selector).first()
  if (!(await el.isVisible())) return null
  const css = await el.evaluate((e) => {
    e.scrollIntoView({ block: 'nearest' })
    const s = getComputedStyle(e)
    const [r, g, b, a = 1] = (s.color.match(/^rgba?\(([^)]+)\)$/)?.[1] ?? '').split(/[\s,/]+/).filter(Boolean).map(Number)
    let opacity = 1
    for (let p: Element | null = e; p; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity)
    const size = parseFloat(s.fontSize)
    return { rgb: [r, g, b], solid: b !== undefined && a === 1 && opacity === 1, large: size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) }
  })
  const box = await el.boundingBox()
  const view = page.viewportSize()
  if (!css.solid || !box || !view) return null
  const x = Math.max(0, box.x), y = Math.max(0, box.y)
  const clip = { x, y, width: Math.min(view.width, box.x + box.width) - x, height: Math.min(view.height, box.y + box.height) - y }
  if (clip.width < 1 || clip.height < 1) return null

  const shown = (await page.screenshot({ clip })).toString('base64')
  // Only this text goes: its children are measured on their own.
  const undo = await el.evaluateHandle((e) => {
    const set = [e as HTMLElement, ...Array.from(e.querySelectorAll<HTMLElement>('*'))]
    const before = set.map((k) => k.getAttribute('style'))
    set.forEach((k) => { k.style.setProperty('color', 'transparent', 'important'); k.style.setProperty('transition', 'none', 'important') })
    return () => set.forEach((k, i) => { if (before[i] === null) k.removeAttribute('style'); else k.setAttribute('style', before[i]!) })
  })
  const bare = (await page.screenshot({ clip })).toString('base64')
  await undo.evaluate((put) => put())

  const ratio = await page.evaluate(async ({ shown, bare, rgb }) => {
    const read = async (b64: string) => {
      const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }))
      const c = document.createElement('canvas')
      c.width = img.width; c.height = img.height
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0)
      return g.getImageData(0, 0, c.width, c.height).data
    }
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [a, b] = [await read(shown), await read(bare)]
    const text = lum(rgb)
    const ratios: number[] = []
    for (let i = 0; i < b.length; i += 4) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) < 6) continue
      const back = lum([b[i], b[i + 1], b[i + 2]])
      ratios.push((Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05))
    }
    ratios.sort((m, n) => m - n)
    // Text as good as its background paints nothing: not proven, so not fine.
    return ratios.length < 20 ? null : ratios[Math.floor(ratios.length * 0.05)]
  }, { shown, bare, rgb: css.rgb })
  return ratio === null ? null : { ratio, need: css.large ? 3 : 4.5 }
}
