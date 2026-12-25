import { installLiquidGlass, type GlassRegistry, type LiquidGlass } from './liquidGlass';

/**
 * Every glass surface in the console, by selector, so the CSS-only surfaces
 * and the injected toasts need no JSX change. Owner 2026-11-29: every spot
 * that used a CSS blur is real glass now (liquidGlass.ts).
 *
 * - panel: big text surfaces over the wallpaper (sliced when tall).
 * - bar: the desktop side menu (below 1,024 px the top bar is solid, styles.css).
 * - pop: menus, lists, the date picker, tooltips, toasts, sheets, dialogs.
 * - control: pick-one tracks, the month picker, glass chips, the help button.
 *
 * Not glass: every bar and panel that floats over scrolling content (save,
 * phone tab, progress bars, Ask Booqy's panel) is solid var(--bq-surface).
 * Over content: the surface floats over scrolling content (Chromium bends it;
 * Safari and Firefox show flat glass there). On scrim: a dialog over a scrim.
 * Not here: the receipts cut with a mask (the sign-in slip, the modal
 * ticket) are opaque paper, and the scrims are a plain tint.
 */
export const CONSOLE_GLASS: GlassRegistry = {
  panel: { selector: '.main, .auth__main, .auth__brand' },
  bar: { selector: '.topbar', over: 'content' },
  pop: [
    { selector: '.lightbox', on: 'scrim' },
    {
      selector: '.connection-notice, .date-cal, .select-list, .feat-pop, .info-tip__pop, .bg-menu, .booqy-update, .booqy-updated, #booqy-shell-update',
      over: 'content',
    },
  ],
  control: { selector: '[data-glide="track"], .month-pick, .help-launcher', over: 'content' },
};

export function installConsoleGlass(): LiquidGlass {
  return installLiquidGlass({ registry: CONSOLE_GLASS });
}
