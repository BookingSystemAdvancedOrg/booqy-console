// Everything Booqy Console stores in the browser, in one place.
//
// The login page shows this list (LoginPage.tsx), so what operators are told
// can't drift from what the app does. No consent banner: all of it is
// strictly necessary to sign in and use the app (the exemption in the
// Swedish Electronic Communications Act, LEK 9 kap. 28 §). Add anything
// for analytics or marketing and that has to be revisited first.
//
// Tokens live in localStorage (Amplify, auth.ts): readable by script on
// this page, which is why the Console's CloudFront sends a strict CSP
// (infrastructure network/cloudfront/platform-admin). A cookie-based
// session would need a backend in front of the operator pool's SRP + MFA
// login; with a handful of operators that is a documented, accepted risk.

export interface StorageEntry {
  name: string;
  kind: "sessionStorage" | "localStorage" | "cookie";
  purpose: string;
  lifetime: string;
}

export const THEME_KEY = "booqy-theme";
export const SOUND_KEY = "booqy-sound";
export const SOUND_VOLUME_KEY = "booqy-sound-volume";
export const APP_HINT_KEY = "booqy-app-hint";
export const GLASS_BACKDROP_KEY = "booqy-glass-backdrop";
export const UPDATED_FLAG_KEY = "booqy-updated";
export const INSTALL_KNOWN_KEY = "booqy-install-have";
export const INSTALL_LATER_KEY = "booqy-install-later";

export const STORAGE_REGISTRY: readonly StorageEntry[] = [
  {
    name: "CognitoIdentityServiceProvider.<client>.*",
    kind: "localStorage",
    purpose: "Your sign-in (access, ID and refresh token, last user, clock drift), set by AWS Amplify.",
    lifetime: "30 days, removed when you sign out",
  },
  {
    name: THEME_KEY,
    kind: "localStorage",
    purpose: "Your choice of light or dark mode (Settings, You, Appearance and sound). Set only when you press it; otherwise the console is light.",
    lifetime: "Until you clear the browser",
  },
  {
    name: SOUND_KEY,
    kind: "localStorage",
    purpose: "Your choice of click sound on or off (Settings, You, Appearance and sound). Sound is on until you switch it off; set only when you press it.",
    lifetime: "Until you clear the browser",
  },
  {
    name: SOUND_VOLUME_KEY,
    kind: "localStorage",
    purpose: "How loud the click sound is, 0-100 (Settings, You, Appearance and sound). Set only when you change it.",
    lifetime: "Until you clear the browser",
  },
  {
    name: GLASS_BACKDROP_KEY,
    kind: "localStorage",
    purpose: "Which background you chose behind the glass on this device: a colour or \"your image\" (Settings, You, Appearance and sound). The picture itself is stored on the server under your operator account and is deleted when you remove it or your account. Without a choice the desktop app is see-through and a browser shows Booqy's backdrop.",
    lifetime: "Until you switch back or clear the browser",
  },
  {
    name: APP_HINT_KEY,
    kind: "localStorage",
    purpose: "That the tip about the desktop app was already shown in this browser, so it appears only once.",
    lifetime: "Until you clear the browser",
  },
  {
    name: INSTALL_KNOWN_KEY,
    kind: "localStorage",
    purpose: "Phones and tablets: that the home screen app is on this device, so the browser stops offering it.",
    lifetime: "Until you clear the browser",
  },
  {
    name: INSTALL_LATER_KEY,
    kind: "localStorage",
    purpose: "Phones and tablets: that you closed \"Add Booqy to your home screen\", so it waits a week.",
    lifetime: "7 days",
  },
  {
    name: "booqy-install-step",
    kind: "sessionStorage",
    purpose: "Which step of the home screen guide you were on, so it opens there again.",
    lifetime: "Until the tab is closed",
  },
  {
    name: UPDATED_FLAG_KEY,
    kind: "sessionStorage",
    purpose: "Set for a moment when you reload for a new version, so the new page can say \"Updated\" once. Removed straight after.",
    lifetime: "Until the page has reloaded",
  },
];
