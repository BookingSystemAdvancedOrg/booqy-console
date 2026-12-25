import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopAppCard } from "../components/DesktopAppCard";
import { CHOICES, detectPhone, knownInstalled, setKnownInstalled, stepsFor, useInstallOffered } from "./install";
import { InstallCard } from "./InstallGuide";
import { installPwa } from "../pwa";
import { PhoneDrawing } from "./PhoneDrawing";

const IOS = (v: string, tail = `Version/${v} Mobile/15E148 Safari/604.1`) =>
  `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${tail}`;
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const DROID = (tail: string) => `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) ${tail}`;
const CHROME = DROID("Chrome/150.0.0.0 Mobile Safari/537.36");

function as(ua: string, standalone = false) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  vi.spyOn(navigator, "platform", "get").mockReturnValue(ua.includes("Macintosh") ? "MacIntel" : ua.includes("iPhone") ? "iPhone" : "Linux armv8l");
  Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: standalone && q.includes("standalone"), media: q, addEventListener() {}, removeEventListener() {} }));
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "maxTouchPoints");
  Reflect.deleteProperty(navigator, "getInstalledRelatedApps");
});

const stepsOf = (ua: string) => {
  const phone = detectPhone({ userAgent: ua, platform: ua.includes("Macintosh") ? "MacIntel" : "x", maxTouchPoints: 5 }, "")!;
  return { phone, steps: stepsFor(phone) };
};

describe("each phone and browser gets its own steps", () => {
  it.each([
    ["iPhone Safari 27", IOS("27.0"), "safari", "Tap the Page Menu button by the address bar.", "bottom-left"],
    ["iPhone Safari 26", IOS("26.0"), "safari", "Tap the ••• button at the bottom right.", "bottom-right"],
    ["iPhone Safari 18", IOS("18.6"), "safari", "Tap the Share button at the bottom.", "bottom-center"],
    ["iPhone Chrome", IOS("", "CriOS/150.0 Mobile/15E148 Safari/604.1"), "chrome", "Tap Share, to the right of the address bar.", "top-right"],
    ["iPhone Edge", IOS("", "Version/26.0 EdgiOS/150.0 Mobile/15E148 Safari/604.1"), "edge", "Open the Edge menu, usually at the bottom right.", "bottom-right"],
    ["iPhone Firefox", IOS("", "FxiOS/150.0 Mobile/15E148 Safari/604.1"), "firefox", "Open the Firefox menu, usually at the bottom right.", "bottom-right"],
    ["iPad Safari", IPAD, "safari", "Tap the Share button at the top right.", "top-right"],
    ["Android Chrome", CHROME, "chrome", "Tap the ⋮ menu next to the address bar.", "top-right"],
    ["Samsung", DROID("SamsungBrowser/29.0 Chrome/140.0 Mobile Safari/537.36"), "samsung", "Tap the menu with three lines, at the bottom right.", "bottom-right"],
  ])("%s", (_, ua, browser, first, spot) => {
    const { phone, steps } = stepsOf(ua);
    expect(phone.browser).toBe(browser);
    expect(steps[0].text).toBe(first);
    expect(steps[0].drawing).toMatchObject({ kind: "bar", spot });
    expect(steps.at(-1)!.text).toBe("Open Booqy Console from your home screen and sign in once.");
  });

  it("old Chrome on Android uses the old menu words", () => {
    expect(stepsOf(DROID("Chrome/141.0.0.0 Mobile Safari/537.36")).steps[1].text).toBe("Tap Install app or Add to Home screen.");
    expect(stepsOf(CHROME).steps[1].text).toBe("Tap Install and create shortcut.");
  });

  it.each([
    ["Instagram on iPhone", IOS("", "Mobile/15E148 Instagram 400.0"), "Safari"],
    ["web view on iPhone", IOS("", "Mobile/15E148"), "Safari"],
    ["Facebook on Android", DROID("Chrome/150.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0]"), "Chrome"],
  ])("%s: leave the app first, with a copy link", (_, ua, target) => {
    const { phone, steps } = stepsOf(ua);
    expect(phone.browser).toBe("inapp");
    expect(steps[0].action).toBe("copy");
    expect(steps[0].text).toContain(`Open this page in ${target}`);
    expect([steps[0].hint].flat().join(" ")).toContain(`paste it into ${target}`);
  });

  // The browser's own menu covers this page: the whole way is said before it opens, and where the button is last.
  it.each(CHOICES.filter((c) => c.phone.browser !== "inapp"))("$label: step 1 says the way and keeps the guide open", ({ phone }) => {
    const hints = [stepsFor(phone)[0].hint].flat();
    expect(hints[0]).toMatch(/^Then tap .+\.$/);
    expect(hints.at(-1)).toContain("Keep this open.");
  });

  it("Safari with the Share button in its bar: says to skip the extra step", () => {
    for (const v of ["26.0", "27.0"]) expect(stepsOf(IOS(v)).steps[0].hint).toContain("See a Share button instead? Tap it and skip step 2.");
  });

  it("Gmail on Android is told by the referrer; computers get nothing", () => {
    expect(detectPhone({ userAgent: CHROME, platform: "Linux", maxTouchPoints: 5 }, "android-app://com.google.android.gm")!.browser).toBe("inapp");
    expect(detectPhone({ userAgent: IPAD, platform: "MacIntel", maxTouchPoints: 0 }, "")).toBeNull();
  });
});

describe("the card", () => {
  const title = () => screen.queryByRole("heading", { name: "Add Booqy to your home screen" });

  it("shows on a phone, and the sheet walks one step at a time and reopens where it was", async () => {
    as(IOS("26.0"));
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveFocus();
    expect(screen.getByText("Step 1 of 5")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Tap Share.")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Show me how" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    expect(screen.getByText("Step 2 of 5")).toBeInTheDocument();
  });

  it("a wrong guess can be changed", async () => {
    as(IOS("26.0"));
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    await userEvent.click(screen.getByRole("button", { name: "Another phone or browser" }));
    await userEvent.click(screen.getByRole("button", { name: "Samsung Internet" }));
    expect(screen.getByText("Tap the menu with three lines, at the bottom right.", { selector: ".install-sheet__text" })).toBeInTheDocument();
  });

  it("reopens on the phone that was chosen", async () => {
    as(IOS("26.0"));
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    await userEvent.click(screen.getByRole("button", { name: "Another phone or browser" }));
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Samsung Internet" }));
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    expect(screen.getByText("Tap Add page to.", { selector: ".install-sheet__text" })).toBeInTheDocument();
  });

  it("is gone after the last step's Done, I have it", async () => {
    as(IOS("26.0"));
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    for (let i = 0; i < 4; i++) await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Open Booqy Console from your home screen and sign in once.", { selector: ".install-sheet__text" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Done, I have it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(title()).toBeNull();
  });

  it("leaving Instagram's browser is not having the app", async () => {
    as(IOS("", "Mobile/15E148 Instagram 455.0"));
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(title()).toBeInTheDocument();
  });

  it("is hidden in the installed app", () => {
    as(IOS("26.0"), true);
    const { container } = render(<InstallCard />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is hidden for 7 days after closing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
    as(CHROME);
    const first = render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Close, ask again in a week" }));
    expect(title()).toBeNull();
    first.unmount();
    vi.setSystemTime(new Date("2027-01-08T11:00:00Z"));
    const second = render(<InstallCard />);
    expect(title()).toBeNull();
    second.unmount();
    vi.setSystemTime(new Date("2027-01-08T13:00:00Z"));
    render(<InstallCard />);
    expect(title()).toBeInTheDocument();
  });

  it("is gone after I already have it", async () => {
    as(CHROME);
    render(<InstallCard />);
    await userEvent.click(screen.getByRole("button", { name: "Show me how" }));
    await userEvent.click(screen.getByRole("button", { name: "I already have it" }));
    expect(title()).toBeNull();
    expect(knownInstalled()).toBe(true);
  });

  it("stays gone when the operator said so, even if this browser could install it too", async () => {
    as(CHROME);
    setKnownInstalled("said");
    render(<InstallCard />);
    act(() => { window.dispatchEvent(new Event("beforeinstallprompt")); });
    expect(title()).toBeNull();
  });

  it("the menu item goes with it", () => {
    as(CHROME);
    const Item = () => <>{useInstallOffered() && "Install app"}</>;
    const { container } = render(<Item />);
    expect(container).toHaveTextContent("Install app");
    act(() => setKnownInstalled("said"));
    expect(container).toBeEmptyDOMElement();
  });

  it("is gone after appinstalled, back when Chrome offers to install again", async () => {
    as(CHROME);
    render(<InstallCard />);
    act(() => { window.dispatchEvent(new Event("appinstalled")); });
    expect(title()).toBeNull();
    act(() => { window.dispatchEvent(new Event("beforeinstallprompt")); });
    expect(title()).toBeInTheDocument();
  });

  it("is gone when Android says the app is installed", async () => {
    as(CHROME);
    Object.defineProperty(navigator, "getInstalledRelatedApps", { value: () => Promise.resolve([{ platform: "webapp" }]), configurable: true });
    render(<InstallCard />);
    await vi.waitFor(() => expect(title()).toBeNull());
  });
});

describe("Chrome's own installation", () => {
  // installPwa listens on window for good: registered once, last use of the event in this file.
  const offer = (outcome: "accepted" | "dismissed") =>
    act(() => { window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome }) })); });

  it("Install on the card: no is no, yes ends on the last step and the card is gone", async () => {
    as(CHROME);
    installPwa();
    render(<InstallCard />);
    offer("dismissed");
    await userEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(await screen.findByRole("button", { name: "Show me how" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    offer("accepted");
    await userEvent.click(screen.getByRole("button", { name: "Install" }));
    expect(await screen.findByText("Open Booqy Console from your home screen and sign in once.", { selector: ".install-sheet__text" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Add Booqy to your home screen" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Done, I have it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Settings", () => {
  it("Install app in the guide itself ends on the last step, with the guide still up", async () => {
    as(CHROME);
    installPwa();
    act(() => { window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: "accepted" }) })); });
    open("/settings#desktop-app");
    const sheet = await screen.findByRole("dialog");
    await userEvent.click(within(sheet).getByRole("button", { name: "Install app" }));
    expect(await within(sheet).findByRole("button", { name: "Done, I have it" })).toBeInTheDocument();
    expect(screen.getByText(/The app is installed/)).toBeInTheDocument();
  });

  const open = (path: string) => render(<MemoryRouter initialEntries={[path]}><DesktopAppCard /></MemoryRouter>);

  it("the menu and /download land on #desktop-app: the same guide opens", async () => {
    as(IOS("26.0"));
    open("/settings#desktop-app");
    expect(await screen.findByRole("dialog")).toHaveAccessibleName("Add Booqy to your home screen");
  });

  it("once installed: one quiet line with a way back to the guide", async () => {
    as(IOS("26.0"));
    setKnownInstalled();
    open("/settings#desktop-app");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show the steps again" }));
    // For a new phone: from the first step, not only the last.
    expect(screen.getByText("Step 1 of 5")).toBeInTheDocument();
  });
});

describe("the drawings show the app as the phone does", () => {
  it("has Booqy's icon in the Add sheet, and nothing under the app's name on the home screen", () => {
    const { container, rerender } = render(<PhoneDrawing tablet={false} drawing={{ kind: "addsheet", toggle: true }} />);
    expect(container.querySelector("image")).toHaveAttribute("href", "/pwa/icon-180.v1.png");
    rerender(<PhoneDrawing tablet={false} drawing={{ kind: "home", label: "Console" }} />);
    const name = [...container.querySelectorAll("text")].find((t) => t.textContent === "Console")!;
    const [x, y] = [Number(name.getAttribute("x")), Number(name.getAttribute("y"))];
    const under = [...container.querySelectorAll("rect.pd-line")].filter((r) => {
      const at = (k: string) => Number(r.getAttribute(k));
      return x > at("x") - 10 && x < at("x") + at("width") + 10 && y + 8 > at("y") && y - 8 < at("y") + at("height");
    });
    expect(under).toHaveLength(0);
  });
});
