import { afterEach, describe, expect, it, vi } from 'vitest'
import { desktopGlassMode, installDesktopGlass } from './desktopGlass'

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36'

describe('desktopGlassMode', () => {
  it('reads what an older see-through shell puts in the user agent', () => {
    expect(desktopGlassMode(`${CHROME} BooqyDesktop/1.1.0 BooqyGlass/vibrancy`)).toBe('vibrancy')
    expect(desktopGlassMode(`${CHROME} BooqyDesktop/1.1.0 BooqyGlass/acrylic`)).toBe('acrylic')
    expect(desktopGlassMode(`${CHROME} BooqyDesktop/1.1.0 BooqyGlass/tint`)).toBe('tint')
  })

  it('is null in a browser, in the current opaque shell and when a shell turned glass off', () => {
    expect(desktopGlassMode(CHROME)).toBeNull()
    expect(desktopGlassMode(`${CHROME} BooqyDesktop/1.3.0`)).toBeNull()
    expect(desktopGlassMode(`${CHROME} BooqyDesktop/1.1.0 BooqyGlass/none`)).toBeNull()
  })
})

describe('installDesktopGlass', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.documentElement.classList.remove('is-desktop-glass')
    delete document.documentElement.dataset.desktopGlass
  })

  it('never makes the page see-through, not even in an older vibrancy shell', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`${CHROME} BooqyDesktop/1.1.0 BooqyGlass/vibrancy`)
    installDesktopGlass()
    expect(document.documentElement.classList.contains('is-desktop-glass')).toBe(false)
    expect(document.documentElement.dataset.desktopGlass).toBeUndefined()
  })

  it('clears a see-through mark left on <html>', () => {
    document.documentElement.classList.add('is-desktop-glass')
    document.documentElement.dataset.desktopGlass = 'acrylic'
    installDesktopGlass()
    expect(document.documentElement.classList.contains('is-desktop-glass')).toBe(false)
    expect(document.documentElement.dataset.desktopGlass).toBeUndefined()
  })

  it('leaves <html> alone in a browser', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME)
    installDesktopGlass()
    expect(document.documentElement.classList.contains('is-desktop-glass')).toBe(false)
  })
})
