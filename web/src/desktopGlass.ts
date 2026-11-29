/**
 * The desktop app's window (owner 2026-11-29). Booqy's desktop shell
 * (desktop/main.cjs) opens an ordinary opaque window: no macOS vibrancy and
 * no Windows acrylic, so nothing behind the window is blurred by the system.
 * The page paints its own sharp wallpaper and the glass is real lenses that
 * bend it (glass/liquidGlass.ts); Electron is Chromium, so the app gets the
 * full lens, the same as in Chrome.
 *
 * Older installed shells still add "BooqyGlass/<mode>" to the user agent and
 * open a see-through window. The page no longer goes transparent for them:
 * the wallpaper covers the window, so they look like the new one until they
 * update. desktopGlassMode only reports what such a shell asked for.
 */
import { installGlassBackdrop } from './glassBackdrop'

export type DesktopGlass = 'vibrancy' | 'acrylic' | 'tint'

export function desktopGlassMode(userAgent: string): DesktopGlass | null {
  const m = /\bBooqyGlass\/(vibrancy|acrylic|tint)\b/.exec(userAgent)
  return m ? (m[1] as DesktopGlass) : null
}

/** Background behind the glass, and cleanup of what the old see-through window left behind. */
export function installDesktopGlass(): void {
  installGlassBackdrop()
  // The removed Background setting kept a picture here; clean it up.
  try {
    localStorage.removeItem('booqy-backdrop')
  } catch {
    // no storage, nothing to clean
  }
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.remove('is-desktop-glass')
  delete root.dataset.desktopGlass
}
