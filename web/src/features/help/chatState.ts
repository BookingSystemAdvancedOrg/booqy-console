import { useSyncExternalStore } from "react";

/** Open the assistant from outside (the command palette, the phone's top bar) and know whether it is on. */

export const OPEN_EVENT = "booqy:help-chat";
let enabledNow = false;
const listeners = new Set<() => void>();

export function openHelpChat() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** Is the assistant on right now? (the palette then shows its action) */
export function helpChatEnabled(): boolean {
  return enabledNow;
}

export function setHelpChatEnabled(on: boolean) {
  enabledNow = on;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useHelpChatEnabled(): boolean {
  return useSyncExternalStore(subscribe, helpChatEnabled);
}
