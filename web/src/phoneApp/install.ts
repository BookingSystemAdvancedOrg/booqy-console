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
  | { kind: "home"; label: string };

export type Step = { text: string; hint?: string | string[]; drawing: Drawing; action?: "install" | "copy" };

const bar = (spot: Spot, glyph: Glyph): Drawing => ({ kind: "bar", spot, glyph });
const list = (from: "bottom" | "top", rows: string[], target: number): Drawing => ({ kind: "list", from, rows, target });

/** Said last on the step where the button is in the browser's own bar, outside this page. */
const keep = (where: string) => `Keep this open. The button is in the browser's own bar, ${where}.`;
const EITHER = "above, or below if your address bar is there";
/** The menu that opens covers this guide, so the whole way is said before it does. */
const then = (...taps: string[]) => `Then tap ${taps.join(", ")}.`;

const ADD_ROW = "Add to Home Screen";
/** Under the icon: iOS uses the page's app title, Android the manifest's short name. */
const final = (label: string): Step => ({ text: "Open Booqy Console from your home screen and sign in once.", hint: "The app keeps its own sign-in.", drawing: { kind: "home", label } });

function iosSteps({ tablet, browser, version }: Phone): Step[] {
  const FINAL = final("Booqy Console");
  const from = tablet ? "top" : "bottom";
  const where = tablet ? "above" : "below";
  const toggle = browser === "safari" && !(version !== null && version < 26);
  const add: Step = {
    text: toggle ? "Leave Open as Web App on, then tap Add." : "Tap Add.",
    hint: "Add is at the top right.",
    drawing: { kind: "addsheet", toggle },
  };
  const scroll: Step = { text: `Scroll down and tap ${ADD_ROW}.`, hint: "Not there? Tap View More first.", drawing: list(from, ["Copy", "Add Bookmark", ADD_ROW, "View More"], 2) };
  if (browser === "chrome") {
    return [
      { text: "Tap Share, to the right of the address bar.", hint: [then(ADD_ROW, "Add"), keep(EITHER)], drawing: bar("top-right", "share") },
      scroll, { ...add, text: "Check the name and tap Add." }, FINAL,
    ];
  }
  if (browser === "edge" || browser === "firefox") {
    const name = browser === "edge" ? "Edge" : "Firefox";
    return [
      {
        text: `Open the ${name} menu, usually at the ${tablet ? "top" : "bottom"} right.`,
        hint: [then("Share", ADD_ROW, "Add"), "See a share icon by the address bar? Tap it and skip step 2.", keep(`usually ${where}`)],
        drawing: bar(tablet ? "top-right" : "bottom-right", "lines"),
      },
      { text: "Tap Share.", drawing: list(from, ["Settings", "Share", "Downloads"], 1) },
      { ...scroll, hint: "Not there? Open this page in Safari instead." }, add, FINAL,
    ];
  }
  if (version !== null && version >= 26 && !tablet) {
    const hint = [then("Share", ADD_ROW, "Add"), "See a Share button instead? Tap it and skip step 2.", `${keep("below")} Not there? Tap the address.`];
    const first: Step = version >= 27
      ? { text: "Tap the Page Menu button by the address bar.", hint, drawing: bar("bottom-left", "page") }
      : { text: "Tap the ••• button at the bottom right.", hint, drawing: bar("bottom-right", "more") };
    return [first, { text: "Tap Share.", drawing: list("bottom", ["Share", "Bookmarks", "New Tab"], 0) }, scroll, add, FINAL];
  }
  const newPad = tablet && version !== null && version >= 26;
  const moreRow = version !== null && version >= 27 ? "View More" : "More";
  const share: Step = {
    text: tablet ? "Tap the Share button at the top right." : "Tap the Share button at the bottom.",
    hint: [newPad ? then(moreRow, ADD_ROW, "Add") : then(ADD_ROW, "Add"), keep(where)],
    drawing: bar(tablet ? "top-right" : "bottom-center", "share"),
  };
  if (newPad) {
    return [share, { text: `Tap ${moreRow}.`, hint: `Already see ${ADD_ROW}? Tap that.`, drawing: list("top", ["Copy", "Add Bookmark", moreRow], 2) },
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
  const FINAL = final("Console");
  // Tablets keep the bar at the top; the menu opens from there.
  const spot: Spot = tablet ? "top-right" : "bottom-right";
  const from = tablet ? "top" : "bottom";
  const where = tablet ? "above" : "below";
  if (canPrompt) {
    return [{ text: "Tap Install app, then tap Install.", drawing: { kind: "dialog", title: "Install app?", buttons: ["Cancel", "Install"], target: 1 }, action: "install" }, FINAL];
  }
  if (browser === "samsung") {
    return [
      { text: `Tap the menu with three lines, ${tablet ? "usually at the top right" : "at the bottom right"}.`, hint: [then("Add page to", "Home screen", "Add"), keep(where)], drawing: bar(spot, "lines") },
      { text: "Tap Add page to.", drawing: list(from, ["Downloads", "Add page to", "Share"], 1) },
      { text: "Tap Home screen.", drawing: list(from, ["Bookmarks", "Quick access", "Home screen"], 2) },
      { text: "Tap Add.", drawing: { kind: "dialog", title: "Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "firefox") {
    return [
      { text: "Tap the ⋮ menu next to the address bar.", hint: [then("More", "Add app to Home screen", "Add"), keep(EITHER)], drawing: bar("top-right", "dots") },
      { text: "Tap More.", drawing: list("top", ["Bookmarks", "Settings", "More"], 2) },
      { text: "Tap Add app to Home screen.", hint: "It may say Add to Home screen.", drawing: list("top", ["Save as PDF", "Add app to Home screen"], 1) },
      { text: "Tap Add.", hint: "It may say Add automatically.", drawing: { kind: "dialog", title: "Add to Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "edge") {
    return [
      { text: "Open the Edge menu: three dots or three lines.", hint: [then("Add to phone", "Install"), keep(`usually ${where}`)], drawing: bar(spot, "lines") },
      { text: "Tap Add to phone.", hint: "It may say Install app or Add to Home screen.", drawing: list(from, ["Downloads", "Add to phone", "Share"], 1) },
      { text: "Tap Install or Add.", drawing: { kind: "dialog", title: "Add to phone", buttons: ["Cancel", "Install"], target: 1 } },
      FINAL,
    ];
  }
  if (browser === "opera") {
    return [
      { text: "Tap the three dot menu, usually at the bottom right.", hint: [then("Add to", "Home screen", "Add"), "Not there? Look at the top right.", keep("usually below")], drawing: bar("bottom-right", "dots") },
      { text: "Tap Add to.", drawing: list("bottom", ["Downloads", "Add to", "Share"], 1) },
      { text: "Tap Home screen.", drawing: list("bottom", ["Bookmarks", "Home screen"], 1) },
      { text: "Tap Add.", hint: "If the phone asks, tap Add automatically.", drawing: { kind: "dialog", title: "Home screen", buttons: ["Cancel", "Add"], target: 1 } },
      FINAL,
    ];
  }
  const old = version !== null && version < 150;
  const menu: Step = {
    text: "Tap the ⋮ menu next to the address bar.",
    hint: [old ? then("Install app or Add to Home screen", "Install") : then("Install and create shortcut", "Install"), keep(EITHER)],
    drawing: bar("top-right", "dots"),
  };
  if (old) {
    return [
      menu,
      { text: "Tap Install app or Add to Home screen.", drawing: list("top", ["New tab", "Downloads", "Install app"], 2) },
      { text: "Tap Install.", hint: "For a plain shortcut the button says Add.", drawing: { kind: "dialog", title: "Install app", buttons: ["Cancel", "Install"], target: 1 } },
      FINAL,
    ];
  }
  return [
    menu,
    { text: "Tap Install and create shortcut.", hint: "It may say Install app or Add to Home screen.", drawing: list("top", ["New tab", "Downloads", "Install and create shortcut"], 2) },
    { text: "Tap Install, not Create shortcut.", hint: "Tap Install again if asked.", drawing: { kind: "dialog", title: "Add to Home screen", buttons: ["Create shortcut", "Install"], target: 1 } },
    FINAL,
  ];
}

export function stepsFor(phone: Phone, canPrompt = false): Step[] {
  if (phone.browser === "inapp") {
    const ios = phone.os === "ios";
    const target = ios ? "Safari" : "Chrome";
    return [
      {
        text: `Open this page in ${target}: tap ${ios ? "•••" : "⋮"} at the top right.`,
        hint: [
          `Then tap ${ios ? "Open in external browser" : "Open in Chrome browser"}, or Open in browser.`,
          ...(ios ? ["See a compass icon? Tap that instead."] : []),
          `No such choice? Copy the link and paste it into ${target}.`,
        ],
        drawing: bar("top-right", ios ? "more" : "dots"),
        action: "copy",
      },
      // Chrome's card says Install when it can do it by itself.
      { text: `In ${target}, sign in and tap ${ios ? "" : "Install or "}Show me how.`, drawing: { kind: "dialog", title: target, buttons: [ios ? "Show me how" : "Install"], target: 0 } },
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
  { label: "iPad, Safari (iPadOS 18 or older)", phone: ios("safari", 18, true) },
  { label: "iPhone, opened from another app", phone: ios("inapp", null) },
  { label: "Android, Chrome", phone: android("chrome") },
  { label: "Samsung Internet", phone: android("samsung") },
  { label: "Android, Firefox", phone: android("firefox") },
  { label: "Android, Edge", phone: android("edge") },
  { label: "Android, Opera", phone: android("opera") },
  { label: "Android, opened from another app", phone: android("inapp") },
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

/** The app is known to be on this device: "1" the browser told us, "said" the operator did. */
export const knownInstalled = () => read(INSTALL_KNOWN_KEY) !== null;
export const setKnownInstalled = (by: "1" | "said" = "1") => { if (!knownInstalled()) write(INSTALL_KNOWN_KEY, by); };
export const hideForAWeek = () => write(INSTALL_LATER_KEY, String(Date.now() + LATER_MS));
export const hiddenForNow = () => Number(read(INSTALL_LATER_KEY)) > Date.now();

/** A phone or tablet running the installed app: nothing about installing shows. */
export function inPhoneApp(): boolean {
  const app = isStandalone() || ["minimal-ui", "fullscreen"].some((m) => !!window.matchMedia?.(`(display-mode: ${m})`).matches);
  return app && isPhoneOrTablet({ ua: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints });
}

if (typeof window !== "undefined") {
  window.addEventListener("appinstalled", () => setKnownInstalled());
  // Chrome only offers what it has not installed itself, so its own word is
  // taken back. The operator's stands: the app may come from another browser.
  window.addEventListener("beforeinstallprompt", () => { if (read(INSTALL_KNOWN_KEY) === "1") write(INSTALL_KNOWN_KEY, null); else changed(); });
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
  return isOffered();
}

export const isOffered = () => showPhoneInstallNav() && !inPhoneApp() && !knownInstalled();
