import { showDownloadNav } from './desktopDownloads'
import { APP_HINT_KEY } from './storageRegistry'

/**
 * Once, only in a desktop browser: a small note that the console is also an
 * app on the computer (its own window, in the Dock or taskbar). The note sits
 * in the page flow (DesktopHint.tsx), never floating over inputs or the menu.
 */
export const APP_HINT_HREF = '/settings#desktop-app'

function seen(): boolean {
  try {
    return localStorage.getItem(APP_HINT_KEY) === '1'
  } catch {
    return true
  }
}

/** Wide enough for the side menu (1,024 px): on phones and tablets the note sat above every page title (owner plan 2026-12-14). */
export const HINT_MIN_WIDTH = 1024

/** Never inside the desktop app (also with reduced transparency), only in a desktop browser at 1,024 px or wider, the same rule as the menu; once. */
export function shouldShowDesktopHint(): boolean {
  if (typeof window === 'undefined') return false
  return window.innerWidth >= HINT_MIN_WIDTH && showDownloadNav() && !seen()
}

/** Shown once: remembered as soon as it is on screen. */
export function rememberDesktopHint(): void {
  try {
    localStorage.setItem(APP_HINT_KEY, '1')
  } catch {
    // without storage the note shows only this time
  }
}
