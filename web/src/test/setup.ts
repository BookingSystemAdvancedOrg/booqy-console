import "@testing-library/jest-dom/vitest";
import { cleanup, configure, getConfig } from "@testing-library/react";
import { afterEach } from "vitest";

// No vitest globals: unmount between tests by hand.
afterEach(cleanup);

// On a loaded machine React yields between painting and running effects, and
// findBy/waitFor/user-event can hand back control in that gap: the test sees
// the new screen before its effects ran. React's scheduler queues on
// setImmediate, so let it run a few turns before the test goes on.
// The real setImmediate is kept, so fake timers do not stop it.
const immediate = globalThis.setImmediate;
const { asyncWrapper } = getConfig();
configure({
  asyncWrapper: (cb) =>
    asyncWrapper(async () => {
      const result = await cb();
      for (let turn = 0; turn < 10; turn++) await new Promise<void>((resolve) => immediate(() => resolve()));
      return result;
    }),
});

// jsdom has no matchMedia; the pages never depend on it, but libraries may ask.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
