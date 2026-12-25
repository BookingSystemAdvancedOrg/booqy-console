import "./installGuide.css";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trapTab } from "../components/focusTrap";
import { BackButton, Icon } from "../components/ds";
import { usePwaInstall } from "../pwa";
import { CHOICES, detectPhone, hiddenForNow, hideForAWeek, isOffered, setKnownInstalled, stepsFor, useInstallState, type Phone } from "./install";
import { PhoneDrawing } from "./PhoneDrawing";

/** Where the guide was left, so it reopens at the same step (this tab only). */
const STEP_KEY = "booqy-install-step";
const savedStep = () => { try { return Number(sessionStorage.getItem(STEP_KEY)) || 0; } catch { return 0; } };
const saveStep = (n: number) => { try { sessionStorage.setItem(STEP_KEY, String(n)); } catch { /* starts at 1 next time */ } };

/** The card on the start page. Gone in the app, once installed, and for a week after closing. */
export function InstallCard() {
  useInstallState();
  const { canPrompt, prompt } = usePwaInstall();
  const [open, setOpen] = useState(false);
  if (!isOffered()) return null;
  return (
    <>
      {!hiddenForNow() && (
        <section className="paper install-card" aria-labelledby="install-card-title">
          <img className="install-card__icon" src="/pwa/icon-180.v1.png" alt="" width={48} height={48} />
          <h2 id="install-card-title">Add Booqy to your home screen</h2>
          <button type="button" className="install-card__close" aria-label="Close, ask again in a week" onClick={hideForAWeek}><Icon name="close" /></button>
          <button type="button" className="btn btn--primary install-card__go" onClick={() => (canPrompt ? void prompt() : setOpen(true))}>
            {canPrompt ? "Install" : "Show me how"}
          </button>
        </section>
      )}
      {open && <InstallSheet onClose={() => setOpen(false)} />}
    </>
  );
}

/** Full height sheet: one step at a time for this phone and browser. */
export function InstallSheet({ onClose }: { onClose: () => void }) {
  const { canPrompt, installed, prompt } = usePwaInstall();
  const [chosen, setChosen] = useState<Phone | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [at, setAt] = useState(savedStep);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragFrom = useRef<number | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  const phone = chosen ?? detectPhone() ?? CHOICES[0].phone;
  const steps = stepsFor(phone, !chosen && canPrompt);
  const index = Math.min(at, steps.length - 1);
  // Installed from the sheet's own button: straight to "open it from the home screen".
  const step = installed ? steps[steps.length - 1] : steps[index];
  const number = installed ? steps.length : index + 1;
  const last = number === steps.length;
  const go = (n: number) => { setAt(n); saveStep(n); setCopied(null); };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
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
      before?.focus?.();
    };
  }, []);

  async function copy() {
    try { await navigator.clipboard.writeText(window.location.origin); setCopied("yes"); } catch { setCopied("no"); }
  }

  return createPortal(
    <div className="paper install-sheet" role="dialog" aria-modal="true" aria-label="Add Booqy to your home screen" ref={box} tabIndex={-1}>
      <div className="install-sheet__head"
           onPointerDown={(e) => { dragFrom.current = e.clientY; }}
           onPointerUp={(e) => { if (dragFrom.current !== null && e.clientY - dragFrom.current > 80) onClose(); dragFrom.current = null; }}>
        <p className="install-sheet__count">{choosing ? "Your phone" : `Step ${number} of ${steps.length}`}</p>
        <button type="button" className="install-card__close" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>

      {choosing ? (
        <ul className="install-sheet__choices">
          {CHOICES.map((c) => (
            <li key={c.label}>
              <button type="button" className="btn btn--ghost" onClick={() => { setChosen(c.phone); setChoosing(false); go(0); }}>{c.label}</button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="install-sheet__body">
          <PhoneDrawing drawing={step.drawing} tablet={phone.tablet} />
          <div className="install-sheet__words">
            <p className="install-sheet__text">{step.text}</p>
            {step.hint && <p className="install-sheet__hint">{step.hint}</p>}
            {step.action === "install" && <button type="button" className="btn btn--primary" onClick={() => void prompt()}>Install app</button>}
            {step.action === "copy" && (
              <>
                <button type="button" className="btn btn--primary" onClick={() => void copy()}>{copied === "yes" ? "Link copied" : "Copy link"}</button>
                {copied === "no" && <p className="install-sheet__hint install-sheet__address">Copy this address: {window.location.origin}</p>}
              </>
            )}
          </div>
        </div>
      )}
      <p className="sr-only" aria-live="polite">{choosing ? "Choose your phone and browser" : `Step ${number} of ${steps.length}. ${step.text}`}</p>

      <div className="install-sheet__foot">
        {choosing ? (
          <BackButton onClick={() => setChoosing(false)}>Back to the steps</BackButton>
        ) : (
          <>
            <div className="install-sheet__nav">
              {number > 1 && <BackButton onClick={() => go(index - 1)} />}
              <button type="button" className="btn btn--primary install-sheet__next" onClick={() => { if (last) { saveStep(0); onClose(); } else go(index + 1); }}>{last ? "Done" : "Next"}</button>
            </div>
            <div className="install-sheet__links">
              <button type="button" onClick={() => { setKnownInstalled(); saveStep(0); onClose(); }}>I already have it</button>
              <button type="button" onClick={() => setChoosing(true)}>Another phone or browser</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
