import type { Drawing, Glyph, Spot } from "./install";

/** Our own simple drawings of the phone, with the button to press marked. */

const GLYPHS: Record<Glyph, string> = {
  share: "M0-9V5M-4.5-4.5L0-9l4.5 4.5M-4-1h-3V10H7V-1H4",
  more: "M-7 0h.01M0 0h.01M7 0h.01",
  page: "M-8-6H8M-8 0H8M-8 6H2",
  dots: "M0-7h.01M0 0h.01M0 7h.01",
  lines: "M-8-6H8M-8 0H8M-8 6H8",
  plus: "M0-6V6M-6 0H6",
};

function Mark({ glyph, x, y, scale = 1, on }: { glyph: Glyph; x: number; y: number; scale?: number; on?: boolean }) {
  const dots = glyph === "more" || glyph === "dots";
  return (
    <path d={GLYPHS[glyph]} transform={`translate(${x} ${y}) scale(${scale})`} className={on ? "pd-glyph pd-glyph--on" : "pd-glyph"}
          strokeWidth={dots ? 3.6 : 1.8} />
  );
}

function Lines({ y, widths }: { y: number; widths: number[] }) {
  return <>{widths.map((w, i) => <rect key={i} x={30} y={y + i * 18} width={w} height={8} rx={4} className="pd-line" />)}</>;
}

/** The button in the browser's bar, magnified, with an arrow to where it sits. */
function Bar({ spot, glyph, tablet }: { spot: Spot; glyph: Glyph; tablet: boolean }) {
  const top = spot === "top-right";
  const wide = tablet ? 40 : 0;
  const x = spot === "bottom-left" ? 38 - wide : spot === "bottom-center" ? 110 : 182 + wide;
  const y = top ? 40 : 318;
  const big = { x: 110, y: top ? 160 : 190 };
  const others = [38, 110, 182].filter((o) => o !== x);
  // Bottom centre is the toolbar of older iPhones: the address sits above it.
  const toolbar = spot === "bottom-center";
  const addressY = toolbar ? y - 40 : y - 12;
  const address = toolbar ? { x: 26, w: 168 }
    : spot === "bottom-left" ? { x: 62 - wide, w: 132 + 2 * wide } : { x: 26 - wide, w: 132 + 2 * wide };
  const dx = x - big.x, dy = y - big.y, len = Math.hypot(dx, dy) || 1;
  const from = { x: big.x + (dx / len) * 40, y: big.y + (dy / len) * 40 };
  const to = { x: x - (dx / len) * 24, y: y - (dy / len) * 24 };
  const head = Math.atan2(to.y - from.y, to.x - from.x);
  const tip = (a: number) => `${to.x - 11 * Math.cos(head + a)},${to.y - 11 * Math.sin(head + a)}`;
  return (
    <>
      <rect x={18 - wide} y={toolbar ? 258 : top ? 20 : 298} width={184 + 2 * wide} height={toolbar ? 80 : 40} rx={12} className="pd-fill" />
      <rect x={address.x} y={addressY} width={address.w} height={24} rx={12} className="pd-screen" />
      <rect x={address.x + 14} y={addressY + 9} width={address.w - 56} height={6} rx={3} className="pd-line" />
      {toolbar && others.map((o) => <circle key={o} cx={o} cy={y} r={4} className="pd-line" />)}
      <Lines y={top ? 80 : 40} widths={[120, 160, 140]} />
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="pd-arrow" />
      <polyline points={`${tip(0.5)} ${to.x},${to.y} ${tip(-0.5)}`} className="pd-arrow" />
      <circle cx={x} cy={y} r={18} className="pd-target" />
      <Mark glyph={glyph} x={x} y={y} on />
      <circle cx={big.x} cy={big.y} r={36} className="pd-target" />
      <Mark glyph={glyph} x={big.x} y={big.y} scale={2.2} on />
    </>
  );
}

function Label({ x, y, children, on, anchor = "start" }: { x: number; y: number; children: string; on?: boolean; anchor?: "start" | "middle" | "end" }) {
  return <text x={x} y={y} textAnchor={anchor} dominantBaseline="central" className={on ? "pd-text pd-text--on" : "pd-text"}>{children}</text>;
}

function List({ from, rows, target }: { from: "bottom" | "top"; rows: string[]; target: number }) {
  const height = rows.length * 44 + 28;
  const top = from === "bottom" ? 340 - height : 28;
  return (
    <>
      <Lines y={from === "bottom" ? 40 : top + height + 20} widths={[120, 160]} />
      <rect x={18} y={top} width={184} height={height} rx={18} className="pd-fill" />
      {rows.map((row, i) => {
        const y = top + 14 + i * 44;
        const on = i === target;
        return (
          <g key={row}>
            <rect x={26} y={y + 3} width={168} height={38} rx={10} className={on ? "pd-target" : "pd-screen"} />
            <Label x={36} y={y + 22} on={on}>{row}</Label>
            {row === "Add to Home Screen" && <Mark glyph="plus" x={182} y={y + 22} scale={0.9} on={on} />}
          </g>
        );
      })}
    </>
  );
}

function AddSheet({ toggle }: { toggle: boolean }) {
  return (
    <>
      <rect x={18} y={22} width={184} height={316} rx={18} className="pd-fill" />
      <Label x={30} y={52}>Cancel</Label>
      <rect x={146} y={34} width={48} height={36} rx={18} className="pd-target" />
      <Label x={170} y={52} anchor="middle" on>Add</Label>
      <rect x={26} y={88} width={168} height={52} rx={12} className="pd-screen" />
      <image href="/pwa/icon-180.v1.png" x={34} y={96} width={36} height={36} />
      <Label x={78} y={114}>Booqy Console</Label>
      {toggle && (
        <>
          <rect x={26} y={154} width={168} height={48} rx={12} className="pd-screen" />
          <Label x={36} y={178}>Open as Web App</Label>
          <rect x={152} y={168} width={34} height={20} rx={10} className="pd-target" />
          <circle cx={176} cy={178} r={7} className="pd-knob" />
        </>
      )}
    </>
  );
}

function Dialog({ title, buttons, target }: { title: string; buttons: string[]; target: number }) {
  return (
    <>
      <Lines y={40} widths={[120, 160, 140]} />
      <rect x={20} y={116} width={180} height={156} rx={20} className="pd-fill" />
      <Label x={110} y={142} anchor="middle">{title}</Label>
      {buttons.map((button, i) => (
        <g key={button}>
          <rect x={34} y={166 + i * 48} width={152} height={38} rx={19} className={i === target ? "pd-target" : "pd-screen"} />
          <Label x={110} y={185 + i * 48} anchor="middle" on={i === target}>{button}</Label>
        </g>
      ))}
    </>
  );
}

function Home() {
  return (
    <>
      {/* the tile under the app stays out: its name is written there */}
      {[0, 1, 2, 3, 6, 7].map((i) => <rect key={i} x={34 + (i % 3) * 58} y={44 + Math.floor(i / 3) * 70} width={36} height={36} rx={9} className="pd-line" />)}
      <circle cx={168} cy={132} r={32} className="pd-ring" />
      <image href="/pwa/icon-180.v1.png" x={148} y={112} width={40} height={40} />
      <Label x={168} y={180} anchor="middle">Console</Label>
    </>
  );
}

export function PhoneDrawing({ drawing, tablet }: { drawing: Drawing; tablet: boolean }) {
  return (
    <svg className={tablet ? "pd pd--tablet" : "pd"} viewBox={tablet ? "-40 0 300 360" : "0 0 220 360"} aria-hidden="true" focusable="false" data-kind={drawing.kind}
         data-spot={drawing.kind === "bar" ? drawing.spot : undefined}>
      <rect x={tablet ? -34 : 6} y={6} width={tablet ? 288 : 208} height={348} rx={tablet ? 22 : 36} className="pd-frame" />
      {drawing.kind === "bar" && <Bar spot={drawing.spot} glyph={drawing.glyph} tablet={tablet} />}
      {drawing.kind === "list" && <g transform={tablet ? "translate(40 0)" : undefined}><List from={drawing.from} rows={drawing.rows} target={drawing.target} /></g>}
      {drawing.kind === "addsheet" && <AddSheet toggle={drawing.toggle} />}
      {drawing.kind === "dialog" && <Dialog title={drawing.title} buttons={drawing.buttons} target={drawing.target} />}
      {drawing.kind === "home" && <Home />}
      {!tablet && <rect x={80} y={12} width={60} height={6} rx={3} className="pd-ink" />}
    </svg>
  );
}
