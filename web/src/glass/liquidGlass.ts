/**
 * Booqy liquid glass (port of the @booqy/brand effects/liquidGlass engine, v2).
 *
 * Every glass surface is a lens: the content behind it stays sharp and a
 * thick rounded bezel bends it toward the rim, with RGB fringes there and an
 * almost undistorted centre. A canvas displacement map (rounded rect, signed
 * distance) feeds an SVG filter: three displacement passes (R, G, B at
 * slightly different strengths), a saturation step, a centre veil for the
 * text and a clip to the shape. No blur anywhere.
 *
 * Two lens shapes:
 *   whole   small surfaces (menus, pills, dialogs, bars): one filter on the
 *           element, one map per size bucket.
 *   sliced  big or tall surfaces (the main panel, long pages): 9 pieces.
 *           Corners and edges carry the lens with tiny size-independent maps;
 *           the centre has no filter at all (just the veil). Cost follows the
 *           bezel area, not the element area, and a resize never builds a map.
 *           The side strips are clamped to the viewport while scrolling.
 *
 * Modes on <html data-lg>:
 *   backdrop  Chromium and the desktop app (Electron): backdrop-filter: url(#lg-...)
 *             bends whatever is behind (wallpaper, scrolling content, other glass).
 *   mirror    Safari (macOS, iPhone, iPad) and Firefox: a viewport-aligned copy
 *             of the wallpaper inside the element gets filter: url(#lg-...).
 *             Glass over content, nested glass, void elements and scroll
 *             containers are flat glass there (tint, rim, RGB edge, no lens).
 *   off       prefers-reduced-transparency: solid surfaces, no filters.
 *
 * Engine internals that must stay (each one is a real bug found while
 * prototyping, see the glass SPEC): objectBoundingBox filter region with an
 * feImage that has no geometry; lens > clip (contain: paint) > wall in the
 * mirror; a discrete feComponentTransfer for the shape clip; no will-change on
 * the wall; refraction capped at 0.42 x bezel; HeadlessChrome detected without
 * \b; 100lvh probe for the wallpaper height; sliced big surfaces, the sliced
 * element itself without backdrop-filter; side strips quantised to 256 px;
 * walls re-aligned on animationend, transitionend and body resize; veil
 * colours converted to rgba() in JS (no color-mix on iOS 15); refresh() on a
 * theme change keeps the governor's flat choices.
 */

export type GlassVariant = 'panel' | 'bar' | 'pop' | 'control' | 'clear';
export type GlassMode = 'backdrop' | 'mirror' | 'off';
export interface GlassRegistryEntry {
  selector: string;
  over?: 'wallpaper' | 'content';
  /** The surface is a dialog over a scrim: the mirrored wallpaper is dimmed to match. */
  on?: 'scrim';
}
export type GlassRegistry = Partial<Record<GlassVariant, string | GlassRegistryEntry | GlassRegistryEntry[]>>;
export interface LiquidGlassOptions {
  selector?: string;
  registry?: GlassRegistry;
}
export interface LiquidGlass {
  readonly mode: GlassMode | null;
  refresh(el?: Element): void;
  destroy(): void;
  stats(): { elements: number; sliced: number; filters: number; maps: number };
}

type Piece = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
type Kind = 'backdrop' | 'mirror' | 'flat' | 'off';
type Shape = 'whole' | 'sliced';

interface Config {
  radius: number;
  bezel: number;
  refract: number;
  chroma: number;
  sat: number;
  veil: string;
  veilCenter: number;
  veilRim: number;
  position: string;
  scroller: boolean;
}
interface LensParams { r: number; bezel: number; refract: number; cfgKey: string }
interface PieceRef { name: Piece | 'whole'; el: HTMLElement; wall: HTMLElement | null; x?: number; y?: number }
interface Item {
  el: HTMLElement;
  ids: string[];
  w: number;
  h: number;
  lens: HTMLElement | null;
  pieces: PieceRef[] | null;
  kind: Kind;
  shape: Shape | null;
  visible: boolean;
  scroller: boolean;
  isVoid: boolean;
  over: 'wallpaper' | 'content';
  sig?: string;
  dirty?: boolean;
  K?: number;
  x?: number | null;
  y?: number | null;
  cl?: string | null;
}
interface State {
  mode: GlassMode;
  selector: string;
  registry: GlassRegistry | null;
  opts: LiquidGlassOptions;
  probe?: HTMLElement;
  ro: ResizeObserver;
  io: IntersectionObserver;
  mo: MutationObserver;
  themeMo: MutationObserver;
}

const SVGNS = 'http://www.w3.org/2000/svg';
// 0 for B = 0, 1 for B >= 1/255.
const STEP_TABLE = '0' + new Array(256).join(' 1');
const PIECES: Piece[] = ['tl', 't', 'tr', 'l', 'c', 'r', 'bl', 'b', 'br'];
// Row (t/m/b) and column (l/m/r) of each piece in the 3 x 3 grid.
const GRID: Record<Piece, { row: 't' | 'm' | 'b'; col: 'l' | 'm' | 'r' }> = {
  tl: { row: 't', col: 'l' }, t: { row: 't', col: 'm' }, tr: { row: 't', col: 'r' },
  l: { row: 'm', col: 'l' }, c: { row: 'm', col: 'm' }, r: { row: 'm', col: 'r' },
  bl: { row: 'b', col: 'l' }, b: { row: 'b', col: 'm' }, br: { row: 'b', col: 'r' },
};
const MAX_FILTERS = 96;
/** px^2, about 800 x 500: bigger whole lenses get one displacement pass. */
export const BIG_AREA = 400000;
/** px^2: whole lenses above this get one displacement pass (no RGB split). */
export const CHROMA_AREA = 120000;
/** px the opaque mirror centre and side strips reach over the rim pieces above and below (liquid-glass.css). */
const CENTRE_OVERLAP = 2;
/** px the mirror top and bottom edges reach into the corners beside them (liquid-glass.css). */
const EDGE_OVERLAP = 1;
const VOID = /^(INPUT|TEXTAREA|SELECT|IMG|VIDEO|CANVAS|IFRAME)$/;

let state: State | null = null;

// ---------------------------------------------------------------- mode
/** Chromium (and Electron) can put url() in backdrop-filter; WebKit and Firefox cannot. */
export function isChromium(ua: string): boolean {
  // No \b before Chrome: "HeadlessChrome/..." must count too.
  // iOS Chrome/Edge/Firefox are WebKit (CriOS/EdgiOS/FxiOS).
  return /(Chrome|Chromium|Edg)\/\d+/.test(ua) && !/\b(CriOS|EdgiOS|FxiOS)\b/.test(ua);
}

export function detectMode(): GlassMode {
  const forced = document.documentElement.getAttribute('data-lg-force');
  if (forced === 'backdrop' || forced === 'mirror' || forced === 'off') return forced;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-transparency: reduce)').matches) return 'off';
  return isChromium(navigator.userAgent) ? 'backdrop' : 'mirror';
}

// ---------------------------------------------------------------- maps
const mapCache = new Map<string, string>(); // key -> data URL

/** ~2 % steps (min 4 px): one map serves many sizes, stretched by at most 1 %. */
export function bucket(v: number): number {
  const step = Math.max(4, Math.round((v * 0.02) / 4) * 4);
  return Math.max(step, Math.round(v / step) * step);
}

// Convex lens profile: 0 at the inner end of the bezel, 1 at the rim.
// Quadratic so the slope is bounded: with refract <= 0.42 * bezel the sample
// position never folds back, which keeps stripes and text from smearing.
const profile = (t: number) => t * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** One map texel for point (px, py) in a w x h rounded rect (radius rr). */
export function texel(px: number, py: number, w: number, h: number, rr: number, bezel: number, d: Uint8ClampedArray | number[], i: number): void {
  const hw = w / 2, hh = h / 2;
  const dx = px - hw, ax = Math.abs(dx), qx = ax - (hw - rr), sx = dx < 0 ? -1 : 1;
  const dy = py - hh, ay = Math.abs(dy), qy = ay - (hh - rr), sy = dy < 0 ? -1 : 1;
  let sd: number, nx: number, ny: number;
  if (qx > 0 && qy > 0) { const L = Math.hypot(qx, qy); sd = L - rr; nx = qx / L; ny = qy / L; }
  else if (qx > qy) { sd = qx - rr; nx = 1; ny = 0; }
  else { sd = qy - rr; nx = 0; ny = 1; }
  const dist = -sd; // distance inside the edge
  let R = 128, G = 128, B = 255;
  // B carries two things: 0 = outside the rounded rect (the filter clips its
  // own output with it; WebKit does not clip filter output), and 1..255 =
  // centre weight for the veil (1 at the rim, 255 in the middle). Alpha stays
  // opaque: a premultiplied map would corrupt R/G at the edge.
  if (dist < 0) { B = 0; }
  else if (dist < bezel) {
    const t = 1 - dist / bezel; // 1 at the rim
    const m = profile(t);
    // Sample inward (toward the centre): the rim magnifies and bends the
    // backdrop toward the edge, and never samples outside the element.
    R = 128 - sx * nx * m * 127;
    G = 128 - sy * ny * m * 127;
    B = 1 + 254 * (1 - smooth(t));
  }
  d[i] = R; d[i + 1] = G; d[i + 2] = B; d[i + 3] = 255;
}

function toUrl(cw: number, ch: number, fill: (d: Uint8ClampedArray) => void): string {
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  let ctx: CanvasRenderingContext2D | null = null;
  try { ctx = cv.getContext('2d'); } catch { ctx = null; }
  if (!ctx) return '';
  const img = ctx.createImageData(cw, ch);
  fill(img.data);
  ctx.putImageData(img, 0, 0);
  return cv.toDataURL('image/png');
}

/** Pixels of a whole-element map (exported for tests). */
export function wholeMapData(bw: number, bh: number, r: number, bezel: number): { cw: number; ch: number; data: Uint8ClampedArray } {
  const s = bw * bh > 160000 ? 0.5 : 1; // big: half resolution
  const cw = Math.max(2, Math.round(bw * s)), ch = Math.max(2, Math.round(bh * s));
  const rr = Math.min(r, bw / 2, bh / 2);
  const data = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    texel((x + 0.5) / s, (y + 0.5) / s, bw, bh, rr, bezel, data, (y * cw + x) * 4);
  }
  return { cw, ch, data };
}

/** Whole-element map, cached by size bucket. */
function buildMap(bw: number, bh: number, r: number, bezel: number): string {
  const key = 'w' + bw + 'x' + bh + 'r' + r + 'b' + bezel;
  const hit = mapCache.get(key);
  if (hit !== undefined) return hit;
  const m = wholeMapData(bw, bh, r, bezel);
  const url = toUrl(m.cw, m.ch, (d) => d.set(m.data));
  mapCache.set(key, url);
  return url;
}

/**
 * Pixels of a piece map for a sliced lens (exported for tests). Size depends
 * only on K (= max(radius, bezel)): corners are K x K, edges 2 x K (or K x 2)
 * and get stretched along the edge, where the map is constant anyway.
 * fadeSides (mirror mode): the side strips are flat there, so the corners
 * fade their sideways (x) displacement to zero at the seam with the strip.
 */
export function pieceMapData(piece: Piece, K: number, r: number, bezel: number, fadeSides: boolean, scale: number): { cw: number; ch: number; data: Uint8ClampedArray } {
  const s = scale;
  const V = 4 * K; // virtual rect big enough for every piece
  const g = GRID[piece];
  const horiz = g.col === 'm', vert = g.row === 'm'; // edge strips: constant along the edge
  const corner = !horiz && !vert;
  const cw = horiz ? 2 : Math.max(1, Math.round(K * s));
  const ch = vert ? 2 : Math.max(1, Math.round(K * s));
  const ox = g.col === 'l' ? 0 : g.col === 'r' ? V - K : 2 * K;
  const oy = g.row === 't' ? 0 : g.row === 'b' ? V - K : 2 * K;
  const data = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const px = horiz ? ox : ox + (x + 0.5) / s;
    const py = vert ? oy : oy + (y + 0.5) / s;
    const i = (y * cw + x) * 4;
    texel(px, py, V, V, r, bezel, data, i);
    if (fadeSides && corner) {
      const ly = g.row === 't' ? K - (y + 0.5) / s : (y + 0.5) / s; // distance from the seam
      const f = smooth(Math.max(0, Math.min(1, ly / (K * 0.6))));
      data[i] = 128 + (data[i] - 128) * f;
    }
  }
  return { cw, ch, data };
}

function buildPieceMap(piece: Piece, K: number, r: number, bezel: number, fadeSides: boolean): string {
  const key = 'p' + piece + 'k' + K + 'r' + r + 'b' + bezel + (fadeSides ? 'f' : '');
  const hit = mapCache.get(key);
  if (hit !== undefined) return hit;
  const s = Math.min(2, window.devicePixelRatio || 1); // tiny maps: render at device scale
  const m = pieceMapData(piece, K, r, bezel, fadeSides, s);
  const url = toUrl(m.cw, m.ch, (d) => d.set(m.data));
  mapCache.set(key, url);
  return url;
}

// ---------------------------------------------------------------- filters
const filters = new Map<string, { el: SVGFilterElement; refs: number; used: number }>();
let svgRoot: SVGSVGElement | null = null;

function ensureSvg(): SVGSVGElement {
  if (svgRoot && svgRoot.isConnected) return svgRoot;
  svgRoot = document.createElementNS(SVGNS, 'svg');
  svgRoot.setAttribute('aria-hidden', 'true');
  svgRoot.setAttribute('width', '0');
  svgRoot.setAttribute('height', '0');
  svgRoot.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  svgRoot.id = 'booqy-liquid-glass';
  document.body.appendChild(svgRoot);
  return svgRoot;
}

function node(tag: string, attrs: Record<string, string | number>, parent?: Element): Element {
  const n = document.createElementNS(SVGNS, tag);
  for (const k in attrs) n.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(n);
  return n;
}

export function hash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

interface FilterCfg { sat: number; veil: string; veilCenter: number; veilRim: number }

/** Builds the filter graph into `parent` (exported for tests). `map` fills the filter region. */
export function buildFilterGraph(parent: Element, id: string, map: string, refract: number, chroma: number, cfg: FilterCfg, clipSource = false): Element {
  // WebKit renders nothing when feImage has userSpaceOnUse geometry on an
  // HTML element, so: filter region = bounding box, feImage without x/y/w/h
  // (fills the region), primitive units in px so scale stays in pixels.
  const el = node('filter', {
    id, x: 0, y: 0, width: 1, height: 1,
    filterUnits: 'objectBoundingBox', primitiveUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  }, parent);
  node('feImage', { href: map, preserveAspectRatio: 'none', result: 'map' }, el);
  const S = refract * 2; // max shift = scale / 2
  const c = chroma;
  const passes: [string, number, string][] = [
    ['R', S * (1 - c), '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'],
    ['G', S, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'],
    ['B', S * (1 + c), '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0'],
  ];
  if (c > 0) {
    for (const p of passes) {
      node('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: p[1].toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' + p[0] }, el);
      node('feColorMatrix', { in: 'd' + p[0], type: 'matrix', values: p[2], result: 'c' + p[0] }, el);
    }
    node('feComposite', { in: 'cR', in2: 'cG', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: 'rg' }, el);
    node('feComposite', { in: 'rg', in2: 'cB', operator: 'arithmetic', k1: 0, k2: 1, k3: 1, k4: 0, result: 'lens' }, el);
  } else {
    node('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: S.toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'lens' }, el);
  }
  node('feColorMatrix', { in: 'lens', type: 'saturate', values: cfg.sat, result: 'sat' }, el);
  // Centre veil: alpha = rim + (centre - rim) * B (B is 1 in the middle, 0 at the rim).
  const vc = cfg.veilCenter, vr = cfg.veilRim;
  // shape = B > 0. A discrete table instead of a x255 matrix: WebKit leaves
  // out-of-range matrix results unclamped and the final 'in' then paints nothing.
  node('feColorMatrix', { in: 'map', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0', result: 'sb' }, el);
  const ct = node('feComponentTransfer', { in: 'sb', result: 'shape' }, el);
  node('feFuncA', { type: 'discrete', tableValues: STEP_TABLE }, ct);
  node('feColorMatrix', { in: 'map', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 ' + (vc - vr).toFixed(3) + ' 0 0', result: 'vb' }, el);
  node('feComposite', { in: 'vb', in2: 'shape', operator: 'arithmetic', k1: 0, k2: 1, k3: vr.toFixed(3), k4: 0, result: 'va' }, el);
  node('feFlood', { 'flood-color': cfg.veil, 'flood-opacity': 1, result: 'vf' }, el);
  node('feComposite', { in: 'vf', in2: 'va', operator: 'in', result: 'veil' }, el);
  node('feComposite', { in: 'veil', in2: 'sat', operator: 'over', result: 'glass' }, el);
  if (clipSource) {
    // Mirror: the wallpaper copy ends in a partly covered column or row when
    // the piece sits at a fractional position, but the veil flood covered it
    // fully: a dark hairline where two pieces meet (measured on the sign-in
    // panel in WebKit). Scaling by the copy's own alpha keeps the colour.
    node('feComposite', { in: 'glass', in2: 'shape', operator: 'in', result: 'clipped' }, el);
    node('feComposite', { in: 'clipped', in2: 'SourceAlpha', operator: 'in' }, el);
  } else {
    node('feComposite', { in: 'glass', in2: 'shape', operator: 'in' }, el);
  }
  return el;
}

/** Shared filter, ref counted. `map` is only built when the filter is new. */
function makeFilter(key: string, map: () => string, refract: number, chroma: number, cfg: FilterCfg): string {
  const id = 'lg-' + hash(key);
  const f = filters.get(id);
  if (f) { f.refs++; f.used = Date.now(); return id; }
  // The mode is one per page, so a filter id never serves both kinds.
  const el = buildFilterGraph(ensureSvg(), id, map(), refract, chroma, cfg, state?.mode === 'mirror') as SVGFilterElement;
  filters.set(id, { el, refs: 1, used: Date.now() });
  gcFilters();
  return id;
}

export function lensParams(w: number, h: number, cfg: Pick<Config, 'radius' | 'bezel' | 'refract' | 'sat' | 'veil' | 'veilCenter' | 'veilRim'>): LensParams {
  const r = Math.round(Math.min(cfg.radius, w / 2, h / 2));
  const bezel = Math.round(Math.max(4, Math.min(cfg.bezel, Math.min(w, h) * 0.38)));
  const refract = Math.min(cfg.refract, bezel * 0.42);
  const cfgKey = [cfg.sat, cfg.veil, cfg.veilCenter, cfg.veilRim].join('|');
  return { r, bezel, refract, cfgKey };
}

function wholeFilter(w: number, h: number, cfg: Config): string {
  const p = lensParams(w, h, cfg);
  const bw = bucket(w), bh = bucket(h);
  const rb = Math.round((p.r * bw) / w); // radius scaled into the bucket
  // Big surfaces: one displacement pass instead of three.
  const chroma = w * h > CHROMA_AREA ? 0 : cfg.chroma;
  const key = ['w', bw, bh, rb, p.bezel, p.refract, chroma, p.cfgKey].join('|');
  return makeFilter(key, () => buildMap(bw, bh, rb, p.bezel), p.refract, chroma, cfg);
}

function release(id: string): void {
  const f = filters.get(id);
  if (f) f.refs = Math.max(0, f.refs - 1);
}

function gcFilters(): void {
  if (filters.size <= MAX_FILTERS) return;
  const idle: [number, string][] = [];
  filters.forEach((f, id) => { if (!f.refs) idle.push([f.used, id]); });
  idle.sort((a, b) => a[0] - b[0]);
  while (filters.size > MAX_FILTERS && idle.length) {
    const id = idle.shift()![1];
    filters.get(id)!.el.remove();
    filters.delete(id);
  }
}

// ---------------------------------------------------------------- elements
const items = new Map<HTMLElement, Item>();

function num(cs: CSSStyleDeclaration, name: string, fallback: number): number {
  const v = parseFloat(cs.getPropertyValue(name));
  return isNaN(v) ? fallback : v;
}

function readConfig(el: HTMLElement): Config {
  const cs = getComputedStyle(el);
  return {
    radius: parseFloat(cs.borderTopLeftRadius) || 0,
    bezel: num(cs, '--lg-bezel', 20),
    refract: num(cs, '--lg-refract', 18),
    chroma: num(cs, '--lg-chroma', 0.08),
    sat: num(cs, '--lg-sat', 1.2),
    veil: (cs.getPropertyValue('--lg-veil') || '#FDFAF6').trim(),
    veilCenter: num(cs, '--lg-veil-center', 0.5),
    veilRim: num(cs, '--lg-veil-rim', 0.05),
    position: cs.position,
    scroller: /(auto|scroll)/.test(cs.overflowY + ' ' + cs.overflowX),
  };
}

/**
 * Any CSS colour + alpha -> rgba() (no color-mix: iOS 15 has none). Hex and
 * rgb()/rgba() are parsed here; anything else goes through a canvas.
 */
export function withAlpha(color: string, a: number): string {
  let r = 0, g = 0, b = 0, a0 = 1;
  const c = color.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(c);
  const fn = /^rgba?\(([^)]*)\)$/i.exec(c);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
    if (h.length === 8) a0 = parseInt(h.slice(6, 8), 16) / 255;
  } else if (fn) {
    const parts = fn[1].split(/[\s,/]+/).filter(Boolean);
    r = +parts[0]; g = +parts[1]; b = +parts[2];
    if (parts[3] != null) a0 = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : +parts[3];
  } else {
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = document.createElement('canvas').getContext('2d'); } catch { ctx = null; }
    if (ctx) {
      ctx.fillStyle = '#000';
      ctx.fillStyle = c;
      const v = String(ctx.fillStyle);
      if (v !== c) return withAlpha(v, a);
    }
  }
  return 'rgba(' + r + ',' + g + ',' + b + ',' + (a * a0).toFixed(3) + ')';
}

function span(cls: string, parent?: Element): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  if (parent) parent.appendChild(s);
  return s;
}

/** The kind an element gets in a mode (exported for tests). */
export function kindFor(mode: GlassMode, over: 'wallpaper' | 'content', isVoid: boolean, scroller: boolean): Kind {
  if (mode === 'off') return 'off';
  if (mode === 'mirror') return over === 'content' || isVoid || scroller ? 'flat' : 'mirror';
  return 'backdrop';
}

function attach(el: HTMLElement): void {
  if (!state || items.has(el)) return;
  // Glass inside glass always sits over content: in WebKit a wallpaper copy
  // there would punch a hole through the parent's veil.
  const nested = !!(el.parentElement && el.parentElement.closest('[data-glass]'));
  const over = nested ? 'content' : el.getAttribute('data-glass-over') === 'content' ? 'content' : 'wallpaper';
  // Void elements (input, textarea, select, img) cannot hold the lens spans.
  const isVoid = VOID.test(el.tagName);
  const cfg = readConfig(el);
  const item: Item = {
    el, ids: [], w: 0, h: 0, lens: null, pieces: null, shape: null, visible: true,
    kind: kindFor(state.mode, over, isVoid, cfg.scroller), scroller: cfg.scroller, isVoid, over,
  };
  items.set(el, item);
  el.setAttribute('data-lg-el', item.kind);
  if (cfg.scroller && state.mode === 'mirror' && over !== 'content' && typeof console !== 'undefined') {
    console.warn('[liquid-glass] scroll container shown as flat glass in WebKit; move scrolling to an inner wrapper for the lens', el);
  }
  if (item.kind === 'off' || item.kind === 'flat') return;
  if (cfg.position === 'static' && !isVoid) el.style.position = 'relative';
  state.ro.observe(el);
  state.io.observe(el);
  schedule(item);
}

function clearLens(item: Item): void {
  item.ids.forEach(release);
  item.ids = [];
  if (item.lens) item.lens.remove();
  item.lens = null; item.pieces = null; item.shape = null;
  item.el.style.removeProperty('--lg-filter');
  item.el.removeAttribute('data-lg-shape');
}

function detach(el: HTMLElement): void {
  const item = items.get(el);
  if (!item) return;
  clearLens(item);
  state?.ro.unobserve(el);
  state?.io.unobserve(el);
  el.removeAttribute('data-lg-el');
  items.delete(el);
}

/** Build a whole lens (one filter) for item. */
function buildWhole(item: Item, w: number, h: number, cfg: Config): void {
  const id = wholeFilter(w, h, cfg);
  const val = 'url(#' + id + ')';
  if (item.kind === 'backdrop') {
    item.el.style.setProperty('--lg-filter', val);
  } else {
    const lens = span('lg-lens');
    lens.setAttribute('aria-hidden', 'true');
    // lens (filter) > clip (overflow hidden + contain: paint) > wall. WebKit
    // sizes the filter region from the painted content; without the
    // contained clip a moved wall shifts the whole lens.
    const clip = span('lg-clip', lens);
    const wall = span('lg-wall', clip);
    lens.style.filter = val;
    item.el.insertBefore(lens, item.el.firstChild);
    item.lens = lens;
    item.pieces = [{ name: 'whole', el: lens, wall, x: 0, y: 0 }];
  }
  item.ids = [id];
}

/** Build a sliced lens (9 pieces) for item. */
function buildSliced(item: Item, w: number, h: number, cfgIn: Config): void {
  const p = lensParams(w, h, cfgIn);
  const K = Math.max(p.r, p.bezel);
  const lens = span('lg-lens lg-lens--sliced');
  lens.setAttribute('aria-hidden', 'true');
  const ids: string[] = [], pieces: PieceRef[] = [];
  // Sliced lenses skip saturation (the centre has no filter at all, the real
  // backdrop shows through its veil, so a saturated rim would leave a seam).
  // The RGB fringe stays on the rim pieces: it fades to nothing at the inner
  // end of the bezel (t = 0), so there is no seam either, and the pieces are
  // small (stronger lens, owner 2026-11-29).
  const cfg: Config = { ...cfgIn, sat: 1 };
  const mix = (a: number) => withAlpha(cfg.veil, a);
  const veilCss = mix(cfg.veilCenter);
  for (const name of PIECES) {
    const pc = span('lg-p lg-p--' + name, lens);
    const piece: PieceRef = { name, el: pc, wall: null };
    if (name === 'c') {
      // Centre: no displacement and no filter: just the veil (matches B = 255
      // in the maps). Costs nothing per frame.
      pc.style.background = veilCss;
      if (item.kind === 'mirror') {
        // WebKit: an unfiltered wallpaper copy under the veil makes the centre
        // opaque, so it can overlap the rim pieces by 2 px and hide the edge
        // row of their filter output (a dark hairline across the panel,
        // measured at a fractional panel position). Moving it is a transform.
        piece.wall = span('lg-wall', span('lg-clip', pc));
        span('lg-veil', pc).style.background = veilCss;
      }
      pieces.push(piece);
      continue;
    }
    if (item.kind === 'mirror' && (name === 'l' || name === 'r')) {
      // WebKit re-runs a filter whenever its wallpaper copy moves, and the
      // long side strips of a panel that scrolls with the page cost ~30 ms
      // per frame. Sides stay clear glass with the veil ramp; the corners and
      // the top and bottom edges keep the lens. Veil ramp = the map's: rim
      // alpha at the edge, smoothstep to the centre alpha over the bezel.
      // Like the centre, the strip carries an unfiltered wallpaper copy under
      // its veil: the corners above and below show a (filtered) copy too, and
      // with the real wallpaper here the seam rows stepped by 13 to 18 grey
      // levels in WebKit. Opaque, so it also reaches 2 px over the corners
      // and hides the edge row of their filter output.
      const stops = [0, 0.25, 0.5, 0.75, 1].map((q) => {
        const t = 1 - q;
        return mix(cfg.veilRim + (cfg.veilCenter - cfg.veilRim) * (1 - smooth(t))) + ' ' + Math.round(q * p.bezel) + 'px';
      });
      piece.wall = span('lg-wall', span('lg-clip', pc));
      span('lg-veil', pc).style.background = 'linear-gradient(to ' + (name === 'l' ? 'right' : 'left') + ', ' + stops.join(', ') + ')';
      pieces.push(piece);
      continue;
    }
    const fade = item.kind === 'mirror';
    const key = ['p', name, K, p.r, p.bezel, p.refract, cfg.chroma, p.cfgKey, fade].join('|');
    const id = makeFilter(key, () => buildPieceMap(name, K, p.r, p.bezel, fade), p.refract, cfg.chroma, cfg);
    ids.push(id);
    const val = 'url(#' + id + ')';
    if (item.kind === 'backdrop') { pc.style.setProperty('-webkit-backdrop-filter', val); pc.style.backdropFilter = val; }
    else pc.style.filter = val;
    if (item.kind === 'mirror') piece.wall = span('lg-wall', span('lg-clip', pc));
    pieces.push(piece);
  }
  lens.style.setProperty('--lg-k', K + 'px');
  item.el.insertBefore(lens, item.el.firstChild);
  item.el.setAttribute('data-lg-shape', 'sliced');
  item.lens = lens; item.pieces = pieces; item.ids = ids; item.K = K;
}

const pending = new Set<Item>();
let rafId = 0;
function schedule(item: Item): void {
  pending.add(item);
  if (!rafId) rafId = requestAnimationFrame(flush);
}

/** Whole or sliced (exported for tests). */
export function wantsSlices(scroller: boolean, w: number, h: number, K: number, viewportH: number): boolean {
  if (scroller) return false;
  if (w < 2 * K + 8 || h < 2 * K + 8) return false;
  return h > viewportH * 0.9 || w * h > BIG_AREA;
}

function flush(): void {
  rafId = 0;
  const list = Array.from(pending);
  pending.clear();
  if (!state) return;
  if (!viewport.h) measureViewport();
  // Read phase.
  // A scroll container whose content fits does not scroll: it may be sliced
  // in Chromium (the pieces would only move if it scrolled). Measured: the
  // 876 px side menu as a whole lens cost ~50 ms per page-scroll frame.
  const reads = list.map((item) => ({
    item, w: Math.round(item.el.offsetWidth), h: Math.round(item.el.offsetHeight), cfg: readConfig(item.el),
    scrolls: item.scroller && (item.el.scrollHeight > item.el.clientHeight + 1 || item.el.scrollWidth > item.el.clientWidth + 1),
  }));
  // Write phase.
  for (const r of reads) {
    const item = r.item;
    // items.get(el) !== item: the element was detached and attached again
    // (its data-glass changed) while this item waited; the new item builds.
    if (!item.el.isConnected || !r.w || !r.h || items.get(item.el) !== item) continue;
    if (item.kind !== 'backdrop' && item.kind !== 'mirror') continue; // flat (governor) or off
    // A lens span React (or text content) wiped out: build it again.
    if (item.lens && !item.lens.isConnected) item.dirty = true;
    const p = lensParams(r.w, r.h, r.cfg);
    const shape: Shape = wantsSlices(r.scrolls, r.w, r.h, Math.max(p.r, p.bezel), viewport.h) ? 'sliced' : 'whole';
    const sig = [shape, p.r, p.bezel, p.refract, r.cfg.chroma, p.cfgKey].join('|');
    // Sliced lenses are size independent: a resize only moves pieces (CSS).
    if (!item.dirty && item.shape === 'sliced' && shape === 'sliced' && item.sig === sig) { item.w = r.w; item.h = r.h; continue; }
    if (!item.dirty && item.shape === 'whole' && shape === 'whole' && item.sig === sig && bucket(r.w) === bucket(item.w) && bucket(r.h) === bucket(item.h)) { item.w = r.w; item.h = r.h; continue; }
    clearLens(item);
    if (shape === 'sliced') buildSliced(item, r.w, r.h, r.cfg); else buildWhole(item, r.w, r.h, r.cfg);
    item.shape = shape; item.sig = sig; item.w = r.w; item.h = r.h; item.dirty = false;
    item.x = item.y = item.cl = null;
  }
  align();
}

// ---------------------------------------------------------------- scroll alignment
// Mirror: move each wall so the copy lines up with the fixed wallpaper.
// Sliced (both modes): clamp the l/c/r pieces to the viewport (plus a margin),
// so a tall panel only renders the part that is on screen.
const viewport = { w: 0, h: 0 };
// Clamp margin: half a viewport, so a fling scroll never shows an unrendered
// band before the next frame re-clamps.
const margin = () => Math.max(160, Math.round(viewport.h / 2));
function measureViewport(): void {
  const probe = state && state.probe;
  viewport.w = document.documentElement.clientWidth;
  viewport.h = probe ? probe.offsetHeight || window.innerHeight : window.innerHeight;
  document.documentElement.style.setProperty('--lg-vw', viewport.w + 'px');
  document.documentElement.style.setProperty('--lg-vh', viewport.h + 'px');
}

let alignRaf = 0;
function onScroll(): void {
  if (!alignRaf) alignRaf = requestAnimationFrame(() => { alignRaf = 0; align(); });
}

// ---------------------------------------------------------------- frame governor
// Safety net for slow GPUs (old Windows laptops in the desktop app, mid
// Android, old iPhones): while the user scrolls, sample frame times; if the
// median of 40 frames is over 25 ms, turn a third of the lenses into flat
// glass (glass over content first, then the smallest), and repeat if still
// slow. Opt out for measurements with <html data-lg-governor="off">.
const gov = { frames: [] as number[], last: 0, until: 0, raf: 0 };
function onScrollSample(): void {
  if (document.documentElement.getAttribute('data-lg-governor') === 'off') return;
  gov.until = performance.now() + 300;
  if (!gov.raf) gov.raf = requestAnimationFrame(sample);
}
function sample(t: number): void {
  if (gov.last) gov.frames.push(t - gov.last);
  gov.last = t;
  if (gov.frames.length >= 40) {
    const sorted = gov.frames.slice().sort((a, b) => a - b);
    gov.frames = [];
    if (sorted[20] > 25) degrade();
  }
  if (state && performance.now() < gov.until) gov.raf = requestAnimationFrame(sample);
  else { gov.raf = 0; gov.last = 0; gov.frames = []; }
}
function degrade(): void {
  const live: Item[] = [];
  items.forEach((it) => { if (it.kind === 'backdrop' || it.kind === 'mirror') live.push(it); });
  if (!live.length) return;
  live.sort((a, b) => Number(b.over === 'content') - Number(a.over === 'content') || a.w * a.h - b.w * b.h);
  for (const it of live.slice(0, Math.ceil(live.length / 3))) {
    clearLens(it);
    it.kind = 'flat';
    it.el.setAttribute('data-lg-el', 'flat');
    state?.ro.unobserve(it.el);
  }
  const html = document.documentElement;
  html.setAttribute('data-lg-degraded', String((Number(html.getAttribute('data-lg-degraded')) || 0) + 1));
}

function align(): void {
  if (!state) return;
  const todo: [Item, number, number][] = [];
  items.forEach((item) => {
    if (!item.visible || !item.lens) return;
    if (item.kind !== 'mirror' && item.shape !== 'sliced') return;
    const rect = item.el.getBoundingClientRect();
    todo.push([item, rect.left + item.el.clientLeft, rect.top + item.el.clientTop]);
  });
  for (const [item, left, top] of todo) {
    if (item.shape === 'sliced' && item.lens && item.pieces) {
      const K = item.K ?? 0, h = item.h;
      // Visible band of the middle row, in element coordinates. Quantised to
      // 256 px steps: the strips change size a few times per screen of
      // scrolling, not every frame (each size change re-creates the filter
      // buffers in WebKit).
      const M = margin(), Q = 256;
      const y0 = Math.max(K, Math.floor((-top - M) / Q) * Q);
      let y1 = Math.min(h - K, Math.ceil((viewport.h - top + M) / Q) * Q);
      if (y1 < y0) y1 = y0;
      const cl = y0 + ':' + y1;
      if (item.cl !== cl) {
        item.cl = cl;
        item.lens.style.setProperty('--lg-y0', y0 + 'px');
        item.lens.style.setProperty('--lg-y1', h - y1 + 'px');
      }
      if (item.kind !== 'mirror') continue;
      const w = item.w;
      for (const pc of item.pieces) {
        if (pc.name === 'whole') continue;
        const g = GRID[pc.name];
        // Top and bottom edges reach 1 px into the corners (liquid-glass.css).
        const ox = g.col === 'l' ? 0 : g.col === 'r' ? w - K : pc.name === 'c' ? K : K - EDGE_OVERLAP;
        const oy = g.row === 't' ? 0 : g.row === 'b' ? h - K : pc.name === 'c' ? K - CENTRE_OVERLAP : y0 - CENTRE_OVERLAP;
        setWall(pc, -Math.round((left + ox) * 2) / 2, -Math.round((top + oy) * 2) / 2);
      }
    } else if (item.pieces) {
      setWall(item.pieces[0], -Math.round(left * 2) / 2, -Math.round(top * 2) / 2);
    }
  }
}

function setWall(pc: PieceRef, x: number, y: number): void {
  if (!pc.wall || (pc.x === x && pc.y === y)) return;
  pc.x = x; pc.y = y;
  pc.wall.style.transform = 'translate(' + x + 'px,' + y + 'px)';
}

// ---------------------------------------------------------------- install
// Optional registry: { panel: '.main', pop: { selector: '.select-list', over: 'content' } }
// tags matching elements with data-glass (and data-glass-over / -on) so
// CSS-only surfaces and runtime-injected toasts need no JSX change.
function entries(spec: string | GlassRegistryEntry | GlassRegistryEntry[]): GlassRegistryEntry[] {
  if (typeof spec === 'string') return [{ selector: spec }];
  return Array.isArray(spec) ? spec : [spec];
}

function tag(root: Element): void {
  const reg = state?.registry;
  if (!reg) return;
  for (const variant of Object.keys(reg) as GlassVariant[]) {
    for (const entry of entries(reg[variant]!)) {
      const mark = (n: Element) => {
        if (!n.hasAttribute('data-glass')) n.setAttribute('data-glass', variant);
        if (entry.over && !n.hasAttribute('data-glass-over')) n.setAttribute('data-glass-over', entry.over);
        if (entry.on && !n.hasAttribute('data-glass-on')) n.setAttribute('data-glass-on', entry.on);
      };
      if (root.matches(entry.selector)) mark(root);
      root.querySelectorAll(entry.selector).forEach(mark);
    }
  }
}

function scan(root: Node, selector: string): void {
  if (root.nodeType !== 1) return;
  const el = root as Element;
  tag(el);
  if (el.matches(selector)) attach(el as HTMLElement);
  el.querySelectorAll<HTMLElement>(selector).forEach(attach);
}

let listeners: [EventTarget, string, EventListener, AddEventListenerOptions | boolean][] = [];
function listen(target: EventTarget, type: string, fn: EventListener, opts: AddEventListenerOptions | boolean): void {
  target.addEventListener(type, fn, opts);
  listeners.push([target, type, fn, opts]);
}

const api: LiquidGlass = {
  get mode() { return state ? state.mode : null; },
  refresh,
  destroy,
  stats() {
    let sliced = 0;
    items.forEach((it) => { if (it.shape === 'sliced') sliced++; });
    return { elements: items.size, sliced, filters: filters.size, maps: mapCache.size };
  },
};

export function installLiquidGlass(opts: LiquidGlassOptions = {}): LiquidGlass {
  if (state) return api;
  if (typeof document === 'undefined' || typeof window === 'undefined' || !document.body) return api;
  // jsdom and very old browsers: CSS alone shows flat glass, nothing to drive.
  if (typeof ResizeObserver === 'undefined' || typeof IntersectionObserver === 'undefined' || typeof MutationObserver === 'undefined') return api;
  const selector = opts.selector || '[data-glass]';
  const html = document.documentElement;
  state = {
    mode: detectMode(), selector, registry: opts.registry || null, opts,
    ro: new ResizeObserver((list) => {
      for (const e of list) {
        if (e.target === document.body) { onScroll(); continue; }
        const it = items.get(e.target as HTMLElement); if (it) schedule(it);
      }
    }),
    io: new IntersectionObserver((list) => {
      for (const e of list) { const it = items.get(e.target as HTMLElement); if (it) it.visible = e.isIntersecting; }
      onScroll();
    }, { rootMargin: '200px' }),
    mo: new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type === 'attributes') {
          const t = rec.target as HTMLElement;
          if (t.matches && t.matches(selector)) { if (items.has(t)) detach(t); attach(t); } else detach(t);
          continue;
        }
        rec.addedNodes.forEach((n) => { if (n.nodeType === 1 && !(n as Element).classList.contains('lg-lens')) scan(n, selector); });
        rec.removedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          const el = n as HTMLElement;
          if (el.classList.contains('lg-lens')) {
            // The page replaced the children of a glass element: rebuild its lens.
            const it = items.get(rec.target as HTMLElement);
            if (it && it.lens === el) { it.dirty = true; schedule(it); }
            return;
          }
          if (items.has(el)) detach(el);
          el.querySelectorAll<HTMLElement>('[data-lg-el]').forEach(detach);
        });
      }
    }),
    // Theme switch: veil colours and tokens change.
    themeMo: new MutationObserver(() => refresh()),
  };
  html.setAttribute('data-lg', state.mode);

  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:100lvh;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  state.probe = probe;
  measureViewport();

  // Layout shifts move glass without resizing it: re-align on body resize.
  state.ro.observe(document.body);

  if (state.mode !== 'off') {
    // Only mirror walls and clamped slices need scroll work; Chromium with
    // whole lenses does nothing here (align() skips them).
    listen(document, 'scroll', onScroll, { capture: true, passive: true });
    listen(document, 'scroll', onScrollSample, { capture: true, passive: true });
    listen(window, 'resize', () => { measureViewport(); onScroll(); }, { passive: true });
    // Entry animations (scale/translate) move glass without a resize.
    listen(document, 'animationend', onScroll, true);
    listen(document, 'transitionend', onScroll, true);
  }

  scan(document.body, selector);
  state.mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-glass', 'data-glass-over'] });
  state.themeMo.observe(html, { attributes: true, attributeFilter: ['data-theme'] });

  const mqT = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-transparency: reduce)') : null;
  if (mqT && typeof mqT.addEventListener === 'function') listen(mqT, 'change', () => { destroy(); installLiquidGlass(opts); }, false);
  return api;
}

function refresh(el?: Element): void {
  if (!state) return;
  const list = el ? [items.get(el as HTMLElement)].filter((x): x is Item => !!x) : Array.from(items.values());
  for (const it of list) { it.dirty = true; schedule(it); }
}

function destroy(): void {
  if (!state) return;
  Array.from(items.keys()).forEach(detach);
  state.ro.disconnect(); state.io.disconnect(); state.mo.disconnect(); state.themeMo.disconnect();
  for (const l of listeners) l[0].removeEventListener(l[1], l[2], l[3]);
  listeners = [];
  if (state.probe) state.probe.remove();
  filters.forEach((f) => f.el.remove());
  filters.clear();
  document.documentElement.removeAttribute('data-lg');
  state = null;
}

export const liquidGlass = api;
