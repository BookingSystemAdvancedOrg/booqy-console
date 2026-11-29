import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONSOLE_GLASS } from './consoleGlass';
import {
  BIG_AREA, bucket, buildFilterGraph, installLiquidGlass, isChromium, kindFor, lensParams,
  pieceMapData, wantsSlices, wholeMapData, withAlpha,
} from './liquidGlass';

const px = (m: { cw: number; data: Uint8ClampedArray }, x: number, y: number) => {
  const i = (y * m.cw + x) * 4;
  return [m.data[i], m.data[i + 1], m.data[i + 2], m.data[i + 3]];
};

describe('displacement map', () => {
  const m = wholeMapData(200, 120, 24, 30);

  it('is neutral and fully veiled in the centre', () => {
    expect(px(m, 100, 60)).toEqual([128, 128, 255, 255]);
  });

  it('samples inward at each rim: the bezel bends the backdrop toward the edge', () => {
    const [lR] = px(m, 0, 60); // left rim: sample to the right (R > 128)
    const [rR] = px(m, 199, 60); // right rim: sample to the left
    const [, tG] = px(m, 100, 0); // top rim: sample down (G > 128)
    const [, bG] = px(m, 100, 119);
    expect(lR).toBeGreaterThan(200);
    expect(rR).toBeLessThan(56);
    expect(tG).toBeGreaterThan(200);
    expect(bG).toBeLessThan(56);
  });

  it('is clear at the rim (B low) and outside the rounded corner (B = 0), always opaque', () => {
    expect(px(m, 100, 0)[2]).toBeLessThan(20);
    expect(px(m, 0, 0)[2]).toBe(0);
    for (let i = 3; i < m.data.length; i += 4) expect(m.data[i]).toBe(255);
  });

  it('renders big maps at half resolution', () => {
    expect(wholeMapData(800, 400, 28, 44).cw).toBe(400);
    expect(wholeMapData(200, 100, 28, 44).cw).toBe(200);
  });
});

describe('piece maps (sliced lens)', () => {
  it('corners are K x K and edges 2 x K or K x 2, whatever the element size', () => {
    expect(pieceMapData('tl', 44, 28, 44, false, 1)).toMatchObject({ cw: 44, ch: 44 });
    expect(pieceMapData('t', 44, 28, 44, false, 1)).toMatchObject({ cw: 2, ch: 44 });
    expect(pieceMapData('l', 44, 28, 44, false, 1)).toMatchObject({ cw: 44, ch: 2 });
    expect(pieceMapData('br', 44, 28, 44, false, 2)).toMatchObject({ cw: 88, ch: 88 });
  });

  it('fades the sideways bend of a corner to nothing at the seam with a flat side strip (mirror)', () => {
    const faded = pieceMapData('tl', 44, 28, 44, true, 1);
    const sharp = pieceMapData('tl', 44, 28, 44, false, 1);
    // last row of the top-left corner meets the left strip
    expect(px(faded, 2, 43)[0]).toBe(128);
    expect(px(sharp, 2, 43)[0]).toBeGreaterThan(128);
  });
});

describe('lens choices', () => {
  it('buckets sizes in about 2 % steps', () => {
    expect(bucket(100)).toBe(100);
    expect(bucket(1003)).toBe(bucket(1001));
    expect(Math.abs(bucket(1234) - 1234)).toBeLessThanOrEqual(12);
  });

  it('caps the shift at 0.42 x bezel and the bezel at 0.38 x the short side', () => {
    const p = lensParams(40, 40, { radius: 999, bezel: 44, refract: 18, sat: 1, veil: '#fff', veilCenter: 0.5, veilRim: 0 });
    expect(p.bezel).toBe(15);
    expect(p.refract).toBeCloseTo(15 * 0.42);
    expect(p.r).toBe(20);
  });

  it('slices tall or big surfaces, never a scroll container', () => {
    expect(wantsSlices(false, 1100, 6000, 44, 860)).toBe(true);
    expect(wantsSlices(false, 1000, 500, 44, 860)).toBe(true); // BIG_AREA
    expect(1000 * 500).toBeGreaterThan(BIG_AREA);
    expect(wantsSlices(false, 420, 600, 44, 860)).toBe(false);
    expect(wantsSlices(true, 1100, 6000, 44, 860)).toBe(false);
  });

  it('shows flat glass in WebKit over content, for void elements and scroll containers', () => {
    expect(kindFor('backdrop', 'content', false, true)).toBe('backdrop');
    expect(kindFor('mirror', 'wallpaper', false, false)).toBe('mirror');
    expect(kindFor('mirror', 'content', false, false)).toBe('flat');
    expect(kindFor('mirror', 'wallpaper', true, false)).toBe('flat');
    expect(kindFor('mirror', 'wallpaper', false, true)).toBe('flat');
    expect(kindFor('off', 'wallpaper', false, false)).toBe('off');
  });
});

describe('browser detection', () => {
  it.each([
    ['Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/141.0 Safari/537.36', true],
    ['Mozilla/5.0 (X11; Linux) AppleWebKit/537.36 HeadlessChrome/141.0 Safari/537.36', true],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/141.0 Safari/537.36 Edg/141.0', true],
    ['Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0 Electron/38.0 Safari/537.36 BooqyDesktop/1.3.0', true],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 CriOS/141.0 Mobile/15E148 Safari/604.1', false],
    ['Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', false],
    ['Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0', false],
  ])('%s', (ua, chromium) => {
    expect(isChromium(ua)).toBe(chromium);
  });
});

describe('filter graph', () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const cfg = { sat: 1.3, veil: '#fdfaf6', veilCenter: 0.58, veilRim: 0.2 };

  it('uses a bounding-box region, an feImage without geometry and no blur', () => {
    const f = buildFilterGraph(svg, 'lg-a', 'data:image/png;base64,x', 12, 0.12, cfg);
    expect(f.getAttribute('filterUnits')).toBe('objectBoundingBox');
    expect(f.getAttribute('primitiveUnits')).toBe('userSpaceOnUse');
    expect(f.getAttribute('color-interpolation-filters')).toBe('sRGB');
    const img = f.querySelector('feImage')!;
    for (const a of ['x', 'y', 'width', 'height']) expect(img.hasAttribute(a)).toBe(false);
    expect(f.querySelector('fe' + 'Gaussian' + 'Blur')).toBeNull(); // split: the no-blur guard reads this file
    expect(f.innerHTML).not.toMatch(/blur/i);
  });

  it('splits R, G and B for the fringe, one pass without chroma', () => {
    const three = buildFilterGraph(svg, 'lg-b', 'x', 12, 0.12, cfg);
    const scales = [...three.querySelectorAll('feDisplacementMap')].map((n) => Number(n.getAttribute('scale')));
    expect(scales).toEqual([24 * 0.88, 24, 24 * 1.12].map((v) => Number(v.toFixed(2))));
    const one = buildFilterGraph(svg, 'lg-c', 'x', 12, 0, cfg);
    expect(one.querySelectorAll('feDisplacementMap')).toHaveLength(1);
  });

  it('clips to the shape with a discrete table (WebKit) and ends in the shape', () => {
    const f = buildFilterGraph(svg, 'lg-d', 'x', 12, 0.12, cfg);
    expect(f.querySelector('feFuncA')!.getAttribute('type')).toBe('discrete');
    const last = f.lastElementChild!;
    expect(last.getAttribute('operator')).toBe('in');
    expect(last.getAttribute('in2')).toBe('shape');
  });

  it('mirror filters also clip to the copy alpha (no hairline at fractional seams)', () => {
    const f = buildFilterGraph(svg, 'lg-e', 'x', 12, 0.12, cfg, true);
    const last = f.lastElementChild!;
    expect(last.getAttribute('operator')).toBe('in');
    expect(last.getAttribute('in2')).toBe('SourceAlpha');
    expect(last.previousElementSibling!.getAttribute('in2')).toBe('shape');
  });
});

describe('withAlpha', () => {
  it('turns any colour into rgba() (no color-mix on iOS 15)', () => {
    expect(withAlpha('#fdfaf6', 0.5)).toBe('rgba(253,250,246,0.500)');
    expect(withAlpha('#fff', 0.25)).toBe('rgba(255,255,255,0.250)');
    expect(withAlpha('rgb(26 18 14 / 0.5)', 0.5)).toBe('rgba(26,18,14,0.250)');
    expect(withAlpha('rgba(26, 18, 14, 0.8)', 1)).toBe('rgba(26,18,14,0.800)');
  });
});

describe('installLiquidGlass', () => {
  afterEach(() => {
    installLiquidGlass().destroy();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-lg-force');
  });

  it('does nothing without observers (jsdom): CSS alone shows flat glass', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    expect(installLiquidGlass().mode).toBeNull();
  });

  it('tags the registry surfaces, marks the mode and keeps over-content and scrim hints', () => {
    class Obs { observe() {} unobserve() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', Obs);
    vi.stubGlobal('IntersectionObserver', Obs);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    document.documentElement.setAttribute('data-lg-force', 'mirror');
    document.body.innerHTML = '<main class="main"><div class="submit-bar"></div></main><div class="palette"></div><div class="select-list"></div><div class="tabs" data-glide="track"></div>';
    const glass = installLiquidGlass({ registry: CONSOLE_GLASS });
    expect(glass.mode).toBe('mirror');
    expect(document.documentElement.getAttribute('data-lg')).toBe('mirror');
    const main = document.querySelector('.main')!;
    expect(main.getAttribute('data-glass')).toBe('panel');
    expect(main.getAttribute('data-lg-el')).toBe('mirror');
    // nested glass sits over content: flat in WebKit
    expect(document.querySelector('.submit-bar')!.getAttribute('data-lg-el')).toBe('flat');
    expect(document.querySelector('.palette')!.getAttribute('data-glass-on')).toBe('scrim');
    expect(document.querySelector('.select-list')!.getAttribute('data-glass-over')).toBe('content');
    expect(document.querySelector('[data-glide]')!.getAttribute('data-glass')).toBe('control');
  });
});
