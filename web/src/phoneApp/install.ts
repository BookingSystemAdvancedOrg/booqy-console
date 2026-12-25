/**
 * "Add Booqy to your home screen" on phones and tablets: which phone and
 * browser this is, its steps, and when to stop asking. The operator account
 * has nowhere to store it, so only this device's signals count.
 */
import { useEffect, useSyncExternalStore } from "react";
import { isDesktopShell, isPhoneOrTablet } from "../desktopDownloads";
import { isIos, isStandalone, showPhoneInstallNav } from "../pwa";
import { INSTALL_KNOWN_KEY, INSTALL_LATER_KEY } from "../storageRegistry";

export type Browser = "safari" | "chrome" | "edge" | "firefox" | "samsung" | "opera" | "inapp";
export type Phone = { os: "ios" | "android"; tablet: boolean; browser: Browser; version: number | null };

type Nav = Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">;

export function detectPhone(nav: Nav = navigator, referrer: string = document.referrer): Phone | null {
  const ua = nav.userAgent;
  if (isDesktopShell(ua) || !isPhoneOrTablet({ ua, platform: nav.platform, maxTouchPoints: nav.maxTouchPoints })) return null;
  const ios = isIos(ua, nav.platform, nav.maxTouchPoints);
  const major = (re: RegExp) => { const m = ua.match(re); return m ? Number(m[1]) : null; };
  if (ios) {
    const tablet = !/iPhone|iPod/.test(ua);
    const own = /CriOS\//.test(ua) ? "chrome" : /EdgiOS\//.test(ua) ? "edge" : /FxiOS\//.test(ua) ? "firefox" : null;
    // A plain web view inside another app has no "Safari/" in its user agent.
    const inapp = /Instagram|FBAN|FBAV|FB_IAB|FBIOS|GSA\//.test(ua) || (!own && !/Safari\//.test(ua));
    // The Safari version, never the OS token: Safari froze that at iOS 18.
    return { os: "ios", tablet, browser: inapp ? "inapp" : own ?? "safari", version: major(/Version\/(\d+)/) };
  }
  const tablet = !/Mobile/.test(ua);
  const browser: Browser =
    /Instagram|FBAN|FBAV|FB_IAB|; wv\)/.test(ua) || /^android-app:\/\/com\.(google\.android\.gm|microsoft\.office\.outlook)/.test(referrer) ? "inapp"
      : /SamsungBrowser\//.test(ua) ? "samsung"
        : /EdgA\//.test(ua) ? "edge"
          : /OPR\//.test(ua) ? "opera"
            : /Firefox\//.test(ua) ? "firefox" : "chrome";
  return { os: "android", tablet, browser, version: major(/Chrome\/(\d+)/) };
}

/** Where the button to press really sits on the screen. */
export type Spot = "bottom-left" | "bottom-center" | "bottom-right" | "top-right";
export type Glyph = "share" | "more" | "page" | "dots" | "lines" | "plus";
export type Drawing =
  | { kind: "bar"; spot: Spot; glyph: Glyph }
  | { kind: "list"; from: "bottom" | "top"; rows: string[]; target: number }
  | { kind: "addsheet"; toggle: boolean }
  | { kind: "dialog"; title: string; buttons: string[]; target: number }
  | { kind: "home" };

export type Step = { text: string; hint?: string; drawing: Drawing; action?: "install" | "copy" };

const bar = (spot: Spot, glyph: Glyph): Drawing => ({ kind: "bar", spot, glyph });
const list = (from: "bottom" | "top", rows: string[], target: number): Drawing => ({ kind: "list", from, rows, target });

/** Said on the step where the button is in the browser's own bar, outside this page. */
const keep = (where: "below" | "above") => `Keep this open. The button is ${where}, in the browser's own bar.`;

const ADD_ROW = "Add to Home Screen";
const FINAL: Step = { text: "Open Booqy Console from your home screen and sign in once.", hint: "The app keeps its own sign-in.", drawing: { kind: "home" } };

function iosSteps({ tablet, browser, version }: Phone): Step[] {
  const spot: Spot = tablet ? "top-right" : "bottom-center";
  const from = tablet ? "top" : "bottom";
  const where = tablet ? "above" : "below";
  const add: Step = {
    text: version !== null && version < 26 || browser !== "safari" ? "Tap Add." : "Leave Open as Web App on, then tap Add.",
    drawing: { kind: "addsheet", toggle: browser === "safari" && !(version !== null && version < 26) },
  };
  const scroll: Step = { text: `Scroll down and tap ${ADD_ROW}.`, hint: "Not there? Tap View More first.", drawing: list(from, ["Copy", "Add Bookmark", ADD_ROW, "View More"], 2) };
  const fallback = "Can't find it? Open this page in Safari instead.";
  if (browser === "chrome") {
    return [{ text: "Tap Share, to the right of the address bar.", hint: keep("above"), drawing: bar("top-right", "share") }, scroll, { ...add, text: "Check the name and tap Add." }, FINAL];
  }
  if (browser === "edge") {
    return [
      { text: "Open the Edge menu, usually at the bottom right.", hint: keep("below"), drawing: bar("bottom-right", "lines") },
      { text: "Tap Share.", drawing: list("bottom", ["Settings", "Share", "Downloads"], 1) },
      { ...scroll, hint: fallback }, add, FINAL,
    ];
  }
  if (browser === "firefox") {
    return [
      { text: "Tap the share icon by the address bar, or open the menu and tap Share.", hint: keep(where), drawing: bar(tablet ? "top-right" : "bottom-right", "share") },
      { ...scroll, hint: fallback }, add, FINAL,
    ];
  }
  if (version !== null && version >= 26 && !tablet) {
    const first: Step = version >= 27
      ? { text: "Tap the Page Menu button by the address bar.", hint: `A Share button in the bar instead? Tap that. ${keep("below")}`, drawing: bar("bottom-left", "page") }
      : { text: "Tap the ••• button at the bottom right.", hint: `A Share button in the bar instead? Tap that. ${keep("below")}`, drawing: bar("bottom-right", "more") };
    return [first, { text: "Tap Share.", drawing: list("bottom", ["Share", "Bookmarks", "New Tab"], 0) }, scroll, add, FINAL];
  }
  const share: Step = { text: tablet ? "Tap the Share button at the top right." : "Tap the Share button at the bottom.", hint: keep(where), drawing: bar(spot, "share") };
  if (tablet && version !== null && version >= 26) {
    const moreRow = version >= 27 ? "View More" : "More";
    return [share, { text: `Tap ${moreRow}.`, drawing: list("top", ["Copy", "Add Bookmark", moreRow], 2) },
      { text: `Tap ${ADD_ROW}.`, drawing: list("top", ["Print", ADD_ROW, "Markup"], 1) }, add, FINAL];
  }
  const last: Step = version === null ? scroll : {
    text: tablet ? `Tap ${ADD_ROW}.` : `Scroll down and tap ${ADD_ROW}.`,
    hint: "Not there? Tap Edit Actions at the bottom of the list and add it.",
    drawing: list(from, ["Copy", "Add Bookmark", ADD_ROW], 2),
  };
  return [share, last, add, FINAL];
}

function androidSteps({ tablet, browser, version }: Phone, canPrompt: boolean): Step[] {
  if (canPrompt) {
    return [{ text: "Tap Install app, then tap Install.", drawing: { kind: "dialog", title: "Install app?", buttons: ["Cancel", "Install"], target: 1 }, action: "install" }, FINAL];
  }
  if (browser === "samsung") {
    return [
      { text: `Tap the menu with three lines, ${tablet ? "usually at the top right" : "at the bottom right"}.`, hint: keep(tablet ? "above" : "below"), drawing: bar(tablet ? "top-right" : "bottom-right", "lines") },
      { text: "Tap Add page to.", drawing: list("bottom", ["Downloads", "Add page to", "Share"], 1) },
      { text: "Tap Home screen.", drawing: list("bottom", ["Bookmarks", "Quick access", "Home screen"], 2) },
      { text: "Tap Add.", drawing: { kind: "dialog", title: "Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "firefox") {
    return [
      { text: "Tap the ⋮ menu next to the address bar.", hint: keep("above"), drawing: bar("top-right", "dots") },
      { text: "Tap More.", drawing: list("top", ["Bookmarks", "Settings", "More"], 2) },
      { text: "Tap Add app to Home screen.", hint: "It may say Add to Home screen.", drawing: list("top", ["Save as PDF", "Add app to Home screen"], 1) },
      { text: "Tap Add.", drawing: { kind: "dialog", title: "Add to Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "edge") {
    return [
      { text: "Open the menu at the bottom of the screen.", hint: keep("below"), drawing: bar("bottom-right", "lines") },
      { text: "Tap Add to phone.", hint: "It may say Install app or Add to Home screen.", drawing: list("bottom", ["Downloads", "Add to phone", "Share"], 1) },
      { text: "Tap Install or Add.", drawing: { kind: "dialog", title: "Add to phone", buttons: ["Cancel", "Install"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "opera") {
    return [
      { text: "Tap the three dot menu at the bottom right.", hint: keep("below"), drawing: bar("bottom-right", "dots") },
      { text: "Tap Add to, then Home screen.", drawing: list("bottom", ["Share", "Add to", "Home screen"], 2) },
      { text: "Tap Add.", hint: "If the phone asks, tap Add automatically.", drawing: { kind: "dialog", title: "Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  const menu: Step = { text: "Tap the ⋮ menu next to the address bar.", hint: `At the bottom if your address bar is there. ${keep("above")}`, drawing: bar("top-right", "dots") };
  if (version !== null && version < 150) {
    return [
      menu,
      { text: "Tap Install app or Add to Home screen.", drawing: list("top", ["New tab", "Downloads", "Install app"], 2) },
      { text: "Tap Install.", hint: "For a plain shortcut the button says Add.", drawing: { kind: "dialog", title: "Install app", buttons: ["Cancel", "Install"], target: 1 } },
      FINAL,
    ];
  }
  return [
    menu,
    { text: "Tap Install and create shortcut.", drawing: list("top", ["New tab", "Downloads", "Install and create shortcut"], 2) },
    { text: "Tap Install, not Create shortcut.", hint: "Tap Install again if asked.", drawing: { kind: "dialog", title: "Add to Home screen", buttons: ["Create shortcut", "Install"], target: 1 } },
    FINAL,
  ];
}

export function stepsFor(phone: Phone, canPrompt = false): Step[] {
  if (phone.browser === "inapp") {
    const target = phone.os === "ios" ? "Safari" : "Chrome";
    return [
      {
        text: "Tap ••• or ⋮ at the top right, then Open in browser.",
        hint: `This app can't add Booqy. No such choice? Copy the link and paste it into ${target}.`,
        drawing: bar("top-right", phone.os === "ios" ? "more" : "dots"),
        action: "copy",
      },
      { text: `In ${target}, sign in and tap Show me how.`, drawing: { kind: "dialog", title: target, buttons: ["Show me how"], target: 0 } },
    ];
  }
  return phone.os === "ios" ? iosSteps(phone) : androidSteps(phone, canPrompt);
}

const ios = (browser: Browser, version: number | null, tablet = false): Phone => ({ os: "ios", tablet, browser, version });
const android = (browser: Browser, version: number | null = null): Phone => ({ os: "android", tablet: false, browser, version });

/** "Another phone or browser": when the guess was wrong. */
export const CHOICES: { label: string; phone: Phone }[] = [
  { label: "iPhone, Safari (iOS 27)", phone: ios("safari", 27) },
  { label: "iPhone, Safari (iOS 26)", phone: ios("safari", 26) },
  { label: "iPhone, Safari (iOS 18 or older)", phone: ios("safari", 18) },
  { label: "iPhone, Chrome", phone: ios("chrome", null) },
  { label: "iPhone, Edge", phone: ios("edge", null) },
  { label: "iPhone, Firefox", phone: ios("firefox", null) },
  { label: "iPad, Safari", phone: ios("safari", 27, true) },
  { label: "Android, Chrome", phone: android("chrome") },
  { label: "Samsung Internet", phone: android("samsung") },
  { label: "Android, Firefox", phone: android("firefox") },
  { label: "Android, Edge", phone: android("edge") },
  { label: "Android, Opera", phone: android("opera") },
];

// --- when to stop asking ----------------------------------------------------

const LATER_MS = 7 * 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version++; listeners.forEach((l) => l()); };

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
function write(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* no storage: asks again */ }
  changed();
}

/** The app is known to be on this device (installed here, or the operator says so). */
export const knownInstalled = () => read(INSTALL_KNOWN_KEY) === "1";
export const setKnownInstalled = (on = true) => write(INSTALL_KNOWN_KEY, on ? "1" : null);
export const hideForAWeek = () => write(INSTALL_LATER_KEY, String(Date.now() + LATER_MS));
export const hiddenForNow = () => Number(read(INSTALL_LATER_KEY)) > Date.now();

/** A phone or tablet running the installed app: nothing about installing shows. */
export function inPhoneApp(): boolean {
  const app = isStandalone() || !!window.matchMedia?.("(display-mode: minimal-ui)").matches;
  return app && isPhoneOrTablet({ ua: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints });
}

if (typeof window !== "undefined") {
  window.addEventListener("appinstalled", () => setKnownInstalled());
  // Chrome only offers to install what is not installed: the app was removed.
  window.addEventListener("beforeinstallprompt", () => { if (knownInstalled()) setKnownInstalled(false); else changed(); });
}

/** Re-renders on every change; also asks Android whether the app is already there. */
export function useInstallState(): void {
  useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => version);
  useEffect(() => {
    const related = (navigator as Navigator & { getInstalledRelatedApps?: () => Promise<unknown[]> }).getInstalledRelatedApps;
    if (!related || knownInstalled()) return;
    related.call(navigator).then((apps) => { if (apps.length > 0) setKnownInstalled(); }, () => undefined);
  }, []);
}

/** The menu's "Install app": phones in the browser, until the app is known to be there. */
export function useInstallOffered(): boolean {
  useInstallState();
  return showPhoneInstallNav() && !knownInstalled();
}

export const isOffered = () => showPhoneInstallNav() && !inPhoneApp() && !knownInstalled();
