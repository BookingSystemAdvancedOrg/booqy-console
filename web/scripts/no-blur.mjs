// Real glass everywhere (owner 2026-11-29): no CSS blur in the console, also
// not from the vendored @booqy/brand sheet. Brand 0.1.0 still carries its old
// frosted rules (.bq-glass, .bq-card--glass, the glide track, the skeleton,
// .glass-refract and an @supports fallback); the console uses none of those
// surfaces, but they would ship in the bundle. This plugin drops every blur
// declaration, the .glass-refract rules and the blur @supports blocks from the
// brand CSS at build time. Once the vendored brand has no blur it does nothing.

const BLUR = /blur\(/

/** Index of the brace that closes the block opened at `open`. */
function closing(css, open) {
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return i
  }
  return css.length - 1
}

/** Removes blur from a (minified or not) style sheet. */
export function stripBlur(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) { out += css.slice(i); break }
    // the prelude: from the last ; or } before the brace
    const prelude = css.slice(i, open)
    const end = closing(css, open)
    const body = css.slice(open + 1, end)
    const head = prelude.trim()
    if (head.startsWith('@')) {
      if (/^@supports/.test(head) && BLUR.test(head)) { i = end + 1; continue }
      if (/^@(media|supports|layer|container|document)/.test(head)) {
        const inner = stripBlur(body)
        out += inner.trim() ? prelude + '{' + inner + '}' : ''
      } else {
        out += prelude + '{' + body + '}'
      }
      i = end + 1
      continue
    }
    const selectors = head.split(',').filter((s) => !/\.glass-refract\b/.test(s))
    if (!selectors.length) { i = end + 1; continue }
    const decls = body
      .split(';')
      .filter((d) => !(BLUR.test(d) && /(^|[\s{])(-webkit-)?(backdrop-)?filter\s*:/.test(d)))
      .join(';')
    const lead = prelude.slice(0, prelude.length - prelude.trimStart().length)
    out += lead + selectors.join(',') + '{' + decls + '}'
    i = end + 1
  }
  return out
}

/**
 * Blur left in a built file (exported for tests): a CSS blur function in a
 * style sheet, and in scripts an SVG Gaussian blur primitive or a blur
 * function with a length (element.blur is a focus call without one).
 */
export function blurInOutput(fileName, code) {
  const found = []
  if (/\.css$/.test(fileName)) {
    if (BLUR.test(code)) found.push('CSS blur')
  } else if (/\.(m?js|html)$/.test(fileName)) {
    if (/fe[G]aussianBlur/i.test(code)) found.push('Gaussian blur primitive')
    if (/blur\(\s*[\d.]/.test(code)) found.push('blur with a length')
  }
  return found
}

/**
 * Vite: strip blur from the vendored brand CSS before it is bundled, and fail
 * the build when any emitted CSS or script still carries blur, whatever path
 * it came in by (a new import of the brand JS glass, another package).
 */
export function noBrandBlurPlugin() {
  return {
    name: 'booqy-no-brand-blur',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]@booqy[\\/]brand[\\/].*\.css(\?|$)/.test(id)) return null
      return { code: stripBlur(code), map: null }
    },
    generateBundle(_options, bundle) {
      const bad = []
      for (const [name, out] of Object.entries(bundle)) {
        const code = out.type === 'chunk' ? out.code : typeof out.source === 'string' ? out.source : null
        if (code == null) continue
        for (const what of blurInOutput(name, code)) bad.push(name + ': ' + what)
      }
      if (bad.length) this.error('Blur in the build (real glass, scripts/no-blur.mjs): ' + bad.join(', '))
    },
  }
}
