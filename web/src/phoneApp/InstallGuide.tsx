import "./installGuide.css";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trapTab } from "../components/focusTrap";
import { BackButton, Icon } from "../components/ds";
import { usePwaInstall } from "../pwa";
import { CHOICES, detectPhone, hiddenForNow, hideForAWeek, isOffered, setKnownInstalled, stepsFor, useInstallState, type Phone } from "./install";
import { PhoneDrawing } from "./PhoneDrawing";

/** Where the guide was left, so it reopens at the same step of the same phone (this tab only): "2" or "2|iPhone, Chrome". */
const STEP_KEY = "booqy-install-step";
function savedPlace(): { at: number; chosen: Phone | null } {
  let saved = "";
  try { saved = sessionStorage.getItem(STEP_KEY) ?? ""; } catch { /* starts at 1 */ }
  const [at, label] = saved.split("|");
  return { at: Number(at) || 0, chosen: CHOICES.find((c) => c.label === label)?.phone ?? null };
}
function savePlace(at: number, chosen: Phone | null) {
  const label = CHOICES.find((c) => c.phone === chosen)?.label;
  try { sessionStorage.setItem(STEP_KEY, label ? `${at}|${label}` : String(at)); } catch { /* starts at 1 next time */ }
}

/** The button that starts it: the browser's own installation when it has one, else the steps. */
export function useInstallStart() {
  const { canPrompt, prompt } = usePwaInstall();
  const [sheet, setSheet] = useState<"steps" | "done" | null>(null);
  return {
    canPrompt,
    open: () => setSheet("steps"),
    start: async () => {
      if (!canPrompt) return setSheet("steps");
      // Opera never fires appinstalled: the answer to the question counts too.
      if (await prompt()) { setKnownInstalled(); setSheet("done"); }
    },
    sheet: sheet && <InstallSheet done={sheet === "done"} onClose={() => setSheet(null)} />,
  };
}

/** The card on the start page. Gone in the app, once installed, and for a week after closing. */
export function InstallCard() {
  useInstallState();
  const { canPrompt, start, sheet } = useInstallStart();
  return (
    <>
      {isOffered() && !hiddenForNow() && (
        <section className="paper install-card" aria-labelledby="install-card-title">
          <img className="install-card__icon" src="/pwa/icon-180.v1.png" alt="" width={48} height={48} />
          <h2 id="install-card-title">Add Booqy to your home screen</h2>
          <button type="button" className="install-card__close" aria-label="Close, ask again in a week" onClick={hideForAWeek}><Icon name="close" /></button>
          <button type="button" className="btn btn--primary install-card__go" onClick={() => void start()}>{canPrompt ? "Install" : "Show me how"}</button>
        </section>
      )}
      {/* Outside the card's condition: the last step stays up when the card goes. */}
      {sheet}
    </>
  );
}

/** Full height sheet: one step at a time for this phone and browser. */
export function InstallSheet({ onClose, done = false }: { onClose: () => void; done?: boolean }) {
  const { canPrompt, installed, prompt } = usePwaInstall();
  const [chosen, setChosen] = useState(() => savedPlace().chosen);
  const [choosing, setChoosing] = useState(false);
  const [at, setAt] = useState(() => savedPlace().at);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragFrom = useRef<number | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  const phone = chosen ?? detectPhone() ?? CHOICES[0].phone;
  const steps = stepsFor(phone, !chosen && canPrompt);
  const index = Math.min(at, steps.length - 1);
  // Installed just now, with this open: straight to "open it from the home screen".
  // Opened again later (a new phone), it walks through every step.
  const before = useRef(installed);
  const [accepted, setAccepted] = useState(done);
  const finished = accepted || (installed && !before.current && !chosen);
  const step = finished ? steps[steps.length - 1] : steps[index];
  const number = finished ? steps.length : index + 1;
  const last = number === steps.length;
  const inapp = phone.browser === "inapp";
  const hints = step.hint === undefined ? [] : [step.hint].flat();
  const go = (n: number, to = chosen) => { setAt(n); savePlace(n, to); setCopied(null); };
  const finish = (have: boolean) => { savePlace(0, null); if (have) setKnownInstalled("said"); onClose(); };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      else if (box.current) trapTab(e, box.current);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

  // The button just pressed may be gone (Back on step 2, a choice in the list): keep focus in the sheet.
  useEffect(() => { if (!box.current?.contains(document.activeElement)) box.current?.focus(); }, [choosing, number]);

  async function copy() {
    try { await navigator.clipboard.writeText(window.location.origin); setCopied("yes"); } catch { setCopied("no"); }
  }

  return createPortal(
    <div className="paper install-sheet" role="dialog" aria-modal="true" aria-label="Add Booqy to your home screen" ref={box} tabIndex={-1}>
      <div className="install-sheet__head"
           onPointerDown={(e) => { dragFrom.current = e.clientY; }}
           onPointerUp={(e) => { if (dragFrom.current !== null && e.clientY - dragFrom.current > 80) onClose(); dragFrom.current = null; }}
           onPointerCancel={() => { dragFrom.current = null; }}>
        <p className="install-sheet__count">{choosing ? "Your phone" : `Step ${number} of ${steps.length}`}</p>
        <button type="button" className="install-card__close" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>

      {choosing ? (
        <ul className="install-sheet__choices">
          {CHOICES.map((c) => (
            <li key={c.label}>
              <button type="button" className="btn btn--ghost" onClick={() => { setChosen(c.phone); setChoosing(false); go(0, c.phone); }}>{c.label}</button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="install-sheet__body">
          <PhoneDrawing drawing={step.drawing} tablet={phone.tablet} />
          <div className="install-sheet__words">
            <p className="install-sheet__text">{step.text}</p>
            {hints.map((h) => <p key={h} className="install-sheet__hint">{h}</p>)}
            {step.drawing.kind === "bar" && phone.os === "ios" && !phone.tablet && !inapp && (
              <p className="install-sheet__hint install-sheet__turn">Turn the phone upright: on its side the button sits elsewhere.</p>
            )}
            {step.action === "install" && <button type="button" className="btn btn--primary" onClick={() => void prompt().then((ok) => { if (ok) { setKnownInstalled(); setAccepted(true); } })}>Install app</button>}
            {step.action === "copy" && (
              <>
                <button type="button" className="btn btn--primary" onClick={() => void copy()}>{copied === "yes" ? "Link copied" : "Copy link"}</button>
                {copied === "no" && <p className="install-sheet__hint install-sheet__address">Copy this address: {window.location.origin}</p>}
              </>
            )}
          </div>
        </div>
      )}
      <p className="sr-only" aria-live="polite">{choosing ? "Choose your phone and browser" : `Step ${number} of ${steps.length}. ${[step.text, ...hints].join(" ")}`}</p>

      <div className="install-sheet__foot">
        {choosing ? (
          <BackButton onClick={() => setChoosing(false)}>Back to the steps</BackButton>
        ) : (
          <>
            <div className="install-sheet__nav">
              {number > 1 && !finished && <BackButton onClick={() => go(index - 1)} />}
              <button type="button" className="btn btn--primary install-sheet__next" onClick={() => (last ? finish(!inapp) : go(index + 1))}>{!last ? "Next" : inapp ? "Done" : "Done, I have it"}</button>
            </div>
            <div className="install-sheet__links">
              {!last && <button type="button" onClick={() => finish(true)}>I already have it</button>}
              {!finished && <button type="button" onClick={() => setChoosing(true)}>Another phone or browser</button>}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
