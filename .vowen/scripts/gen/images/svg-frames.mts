/**
 * @file Deterministic multi-frame detection, timestamp sampling, and static
 *   frame materialization for animated SVGs (CSS `@keyframes` / `animation`
 *   and SMIL `<animate>` / `<animateTransform>` / `<set>`). Materializes each
 *   sampled timestamp into a static SVG snapshot that `@resvg/resvg-wasm` can
 *   rasterize offline with zero browser startup overhead.
 */

// Matches CSS `@keyframes <name> { ... }` blocks and `animation:` declarations.
const CSS_ANIMATION_RE = /@keyframes\b|\banimation(?:-name)?\s*:/iu
// Matches SMIL animation elements in SVG markup.
const SMIL_ANIMATION_RE =
  /<(?:animate|animateTransform|animateMotion|animateColor|set)\b/iu
// Matches a CSS `@keyframes <name> { ... }` block (single level of nested `{}`).
const KEYFRAMES_BLOCK_RE =
  /@keyframes\s+([A-Za-z0-9_-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gu
// Matches a stop inside `@keyframes`, e.g. `33.34% { opacity: 1 }` or `from { ... }`.
const KEYFRAME_STOP_RE = /([0-9.,%\sfromto]+)\s*\{([^{}]*)\}/giu
// Matches a CSS rule binding a selector to an `animation:` shorthand.
const CSS_ANIM_RULE_RE = /([^{}@;]+?)\s*\{([^{}]*\banimation\s*:[^{}]*)\}/giu
// Matches CSS `animation:` declaration value inside a rule body.
const ANIM_DECL_RE = /\banimation\s*:\s*([^;]+)/iu
// Matches duration tokens like `2.1s` or `500ms`.
const DURATION_TOKEN_RE = /^(\d+(?:\.\d+)?|\.\d+)(ms|s)$/iu
// Matches `<style>...</style>` blocks in SVG.
const STYLE_TAG_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/giu
// Matches SMIL `<animate .../>` or `<set .../>` self-closing tags.
const SMIL_TAG_RE =
  /<(animate|animateTransform|set)\b([^>]*?)(?:\/>|><\/\1>)/giu
// Matches XML attribute `name="value"` or `name='value'`.
const XML_ATTR_RE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu

const MAX_ANIMATED_FRAMES = 12
const DEFAULT_DURATION_MS = 1000

interface KeyframeStop {
  readonly pct: number
  readonly props: Readonly<Record<string, string>>
}

interface CssAnimationBinding {
  readonly selector: string
  readonly name: string
  readonly durationMs: number
  readonly delayMs: number
  readonly timing: 'linear' | 'step-end' | 'step-start'
  readonly infinite: boolean
}

export function isAnimatedSvg(svg: string): boolean {
  return CSS_ANIMATION_RE.test(svg) || SMIL_ANIMATION_RE.test(svg)
}

function parseTimeMs(token: string | undefined): number | undefined {
  if (!token) {
    return undefined
  }
  const match = DURATION_TOKEN_RE.exec(token.trim())
  if (!match) {
    return undefined
  }
  const value = Number.parseFloat(match[1]!)
  if (!Number.isFinite(value) || value < 0) {
    return undefined
  }
  return match[2]!.toLowerCase() === 'ms' ? value : value * 1000
}

function parseCssDeclarations(body: string): Record<string, string> {
  const props: Record<string, string> = {}
  const parts = body.split(';')
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!.trim()
    if (!part) {
      continue
    }
    const colon = part.indexOf(':')
    if (colon <= 0) {
      continue
    }
    const key = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (key && val) {
      props[key] = val
    }
  }
  return props
}

function parseKeyframes(css: string): Map<string, KeyframeStop[]> {
  const map = new Map<string, KeyframeStop[]>()
  KEYFRAMES_BLOCK_RE.lastIndex = 0
  let blockMatch: RegExpExecArray | null
  while ((blockMatch = KEYFRAMES_BLOCK_RE.exec(css)) !== null) {
    const name = blockMatch[1]!
    const body = blockMatch[2]!
    const stops: KeyframeStop[] = []
    KEYFRAME_STOP_RE.lastIndex = 0
    let stopMatch: RegExpExecArray | null
    while ((stopMatch = KEYFRAME_STOP_RE.exec(body)) !== null) {
      const selectors = stopMatch[1]!.split(',')
      const props = parseCssDeclarations(stopMatch[2]!)
      for (const rawSel of selectors) {
        const sel = rawSel.trim().toLowerCase()
        let pct: number | undefined
        if (sel === 'from') {
          pct = 0
        } else if (sel === 'to') {
          pct = 100
        } else if (sel.endsWith('%')) {
          const parsed = Number.parseFloat(sel.slice(0, -1))
          if (Number.isFinite(parsed)) {
            pct = Math.max(0, Math.min(100, parsed))
          }
        }
        if (pct !== undefined) {
          stops.push({ pct, props })
        }
      }
    }
    const sortedStops = stops.toSorted((a, b) => a.pct - b.pct)
    if (sortedStops.length > 0) {
      map.set(name, sortedStops)
    }
  }
  return map
}

function parseAnimationBindings(
  css: string,
  keyframes: ReadonlyMap<string, readonly KeyframeStop[]>,
): CssAnimationBinding[] {
  const bindings: CssAnimationBinding[] = []
  // Strip `@keyframes` blocks before scanning regular rules.
  const stripped = css.replace(KEYFRAMES_BLOCK_RE, '')
  CSS_ANIM_RULE_RE.lastIndex = 0
  let ruleMatch: RegExpExecArray | null
  while ((ruleMatch = CSS_ANIM_RULE_RE.exec(stripped)) !== null) {
    const selector = ruleMatch[1]!.trim()
    const body = ruleMatch[2]!
    const decl = ANIM_DECL_RE.exec(body)
    if (!decl) {
      continue
    }
    const tokens = decl[1]!.trim().split(/\s+/u)
    let name: string | undefined
    let durationMs: number | undefined
    let delayMs = 0
    let timing: CssAnimationBinding['timing'] = 'linear'
    let infinite = false
    for (const token of tokens) {
      const lower = token.toLowerCase()
      const ms = parseTimeMs(token)
      if (ms !== undefined) {
        if (durationMs === undefined) {
          durationMs = ms
        } else {
          delayMs = ms
        }
      } else if (lower === 'step-end') {
        timing = 'step-end'
      } else if (lower === 'step-start') {
        timing = 'step-start'
      } else if (lower === 'infinite') {
        infinite = true
      } else if (keyframes.has(token)) {
        name = token
      }
    }
    if (name) {
      bindings.push({
        selector,
        name,
        durationMs: durationMs ?? DEFAULT_DURATION_MS,
        delayMs,
        timing,
        infinite,
      })
    }
  }
  return bindings
}

function extractCssFromSvg(svg: string): string {
  const chunks: string[] = []
  STYLE_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = STYLE_TAG_RE.exec(svg)) !== null) {
    chunks.push(match[1]!)
  }
  return chunks.join('\n')
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  XML_ATTR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = XML_ATTR_RE.exec(raw)) !== null) {
    attrs[match[1]!] = match[2] ?? match[3] ?? ''
  }
  return attrs
}

function collectSmilDurationsMs(svg: string): number[] {
  const durations: number[] = []
  SMIL_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SMIL_TAG_RE.exec(svg)) !== null) {
    const attrs = parseXmlAttrs(match[2]!)
    const dur = parseTimeMs(attrs['dur'])
    const begin = parseTimeMs(attrs['begin']) ?? 0
    if (dur !== undefined && dur > 0) {
      durations.push(begin + dur)
    } else if (begin > 0) {
      durations.push(begin)
    }
  }
  return durations
}

/**
 * Computes deterministic sample timestamps (in ms) covering every distinct
 * `@keyframes` interval (for step-based animations like multi-frame terminal
 * snapshots) plus evenly spaced samples across the animation cycle.
 */
export function sampleSvgAnimationTimes(
  svg: string,
  maxFrames = MAX_ANIMATED_FRAMES,
): number[] {
  if (!isAnimatedSvg(svg)) {
    return [0]
  }
  const css = extractCssFromSvg(svg)
  const keyframes = parseKeyframes(css)
  const bindings = parseAnimationBindings(css, keyframes)
  const smilDurs = collectSmilDurationsMs(svg)

  const maxDurationMs = Math.max(
    ...bindings.map(b => b.durationMs + b.delayMs),
    ...smilDurs,
    DEFAULT_DURATION_MS,
  )

  const timeSet = new Set<number>()
  // Collect the union of normalized keyframe timestamps across all bindings,
  // then sample the midpoint of each non-degenerate interval so step-based
  // multi-frame SVGs capture every distinct frame cleanly without boundary hits.
  const boundaries = new Set<number>()
  for (const binding of bindings) {
    const stops = keyframes.get(binding.name)
    if (!stops || binding.durationMs <= 0) {
      continue
    }
    for (const stop of stops) {
      boundaries.add(
        Math.round(binding.delayMs + (stop.pct / 100) * binding.durationMs),
      )
    }
  }
  const sortedBounds = [...boundaries].toSorted((a, b) => a - b)
  const minSpanMs = Math.max(10, Math.round(maxDurationMs * 0.01))
  for (let i = 0; i + 1 < sortedBounds.length; i += 1) {
    const span = sortedBounds[i + 1]! - sortedBounds[i]!
    if (span < minSpanMs) {
      continue
    }
    timeSet.add(Math.round((sortedBounds[i]! + sortedBounds[i + 1]!) / 2))
  }

  if (timeSet.size === 0) {
    const defaultRatios = [0, 0.25, 0.5, 0.75, 1]
    for (const r of defaultRatios) {
      timeSet.add(Math.round(r * maxDurationMs))
    }
  }

  const sorted = [...timeSet].toSorted((a, b) => a - b)
  if (sorted.length <= maxFrames) {
    return sorted
  }
  const sampled: number[] = []
  for (let i = 0; i < maxFrames; i += 1) {
    const idx = Math.round((i * (sorted.length - 1)) / (maxFrames - 1))
    sampled.push(sorted[idx]!)
  }
  return [...new Set(sampled)]
}

function interpolateValue(
  left: string,
  right: string,
  fraction: number,
  timing: CssAnimationBinding['timing'],
): string {
  if (timing === 'step-end') {
    return fraction >= 1 ? right : left
  }
  if (timing === 'step-start') {
    return fraction > 0 ? right : left
  }
  const a = Number(left)
  const b = Number(right)
  if (Number.isFinite(a) && Number.isFinite(b) && left !== '' && right !== '') {
    return String(Number((a + (b - a) * fraction).toFixed(4)))
  }
  return fraction < 0.5 ? left : right
}

function evaluateKeyframesAtPct(
  stops: readonly KeyframeStop[],
  pct: number,
  timing: CssAnimationBinding['timing'],
): Record<string, string> {
  if (stops.length === 0) {
    return {}
  }
  if (pct <= stops[0]!.pct) {
    return { ...stops[0]!.props }
  }
  const last = stops[stops.length - 1]!
  if (pct >= last.pct) {
    return { ...last.props }
  }
  let left = stops[0]!
  let right = last
  for (let i = 0; i + 1 < stops.length; i += 1) {
    if (pct >= stops[i]!.pct && pct <= stops[i + 1]!.pct) {
      left = stops[i]!
      right = stops[i + 1]!
      break
    }
  }
  const span = right.pct - left.pct
  const fraction = span > 0 ? (pct - left.pct) / span : 1
  const out: Record<string, string> = { ...left.props }
  for (const key of Object.keys(right.props)) {
    const lVal = left.props[key]
    const rVal = right.props[key]!
    out[key] =
      lVal !== undefined ? interpolateValue(lVal, rVal, fraction, timing) : rVal
  }
  return out
}

function parseSmilValuesList(
  attrs: Readonly<Record<string, string>>,
): string[] {
  if (attrs['values']) {
    return attrs['values']
      .split(';')
      .map(v => v.trim())
      .filter(Boolean)
  }
  if (attrs['from'] !== undefined && attrs['to'] !== undefined) {
    return [attrs['from'].trim(), attrs['to'].trim()]
  }
  return []
}

function evaluateSmilValueAtTime(
  attrs: Readonly<Record<string, string>>,
  timeMs: number,
): string | undefined {
  const beginMs = parseTimeMs(attrs['begin']) ?? 0
  const durMs = parseTimeMs(attrs['dur']) ?? DEFAULT_DURATION_MS
  if (timeMs < beginMs) {
    return undefined
  }
  const elapsed = timeMs - beginMs
  const repeatInfinite = attrs['repeatCount'] === 'indefinite'
  if (!repeatInfinite && elapsed > durMs && attrs['fill'] !== 'freeze') {
    return undefined
  }
  if (attrs['to'] !== undefined && !attrs['from'] && !attrs['values']) {
    return attrs['to']
  }
  const values = parseSmilValuesList(attrs)
  if (values.length === 0) {
    return undefined
  }
  if (values.length === 1) {
    return values[0]
  }
  const cycleElapsed =
    durMs > 0
      ? repeatInfinite
        ? elapsed % durMs
        : Math.min(elapsed, durMs)
      : 0
  const progress = durMs > 0 ? cycleElapsed / durMs : 1
  const scaled = progress * (values.length - 1)
  const idx = Math.min(values.length - 2, Math.floor(scaled))
  const frac = scaled - idx
  return interpolateValue(values[idx]!, values[idx + 1]!, frac, 'linear')
}

// Matches a direct SVG parent element whose only child tags are SMIL tags.
const SMIL_PARENT_RE =
  /<([A-Za-z][\w:-]*)(\s[^>]*)?>((?:[^<]|<\/?(?:animate|animateTransform|animateMotion|animateColor|set)\b)*?)<\/\1>/gu

function materializeSmilAtTime(svg: string, timeMs: number): string {
  if (!SMIL_ANIMATION_RE.test(svg)) {
    return svg
  }
  SMIL_PARENT_RE.lastIndex = 0
  return svg.replace(
    SMIL_PARENT_RE,
    (full, tag: string, rawAttrs: string | undefined, inner: string) => {
      if (!SMIL_ANIMATION_RE.test(inner)) {
        return full
      }
      const overrides = new Map<string, string>()
      const cleanedInner = inner.replace(
        SMIL_TAG_RE,
        (_smilFull, smilTag: string, smilRawAttrs: string) => {
          const attrs = parseXmlAttrs(smilRawAttrs)
          const attrName =
            smilTag.toLowerCase() === 'animatetransform'
              ? 'transform'
              : attrs['attributeName']
          if (!attrName) {
            return ''
          }
          const value = evaluateSmilValueAtTime(attrs, timeMs)
          if (value !== undefined) {
            const formatted =
              smilTag.toLowerCase() === 'animatetransform' && attrs['type']
                ? `${attrs['type']}(${value})`
                : value
            overrides.set(attrName, formatted)
          }
          return ''
        },
      )
      let attrsText = rawAttrs ?? ''
      for (const [name, value] of overrides) {
        const existingRe = new RegExp(
          `\\b${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`,
          'u',
        )
        if (existingRe.test(attrsText)) {
          attrsText = attrsText.replace(existingRe, `${name}="${value}"`)
        } else {
          attrsText = `${attrsText} ${name}="${value}"`
        }
      }
      return `<${tag}${attrsText}>${cleanedInner}</${tag}>`
    },
  )
}

/**
 * Materializes an animated SVG at a specific timestamp `timeMs` into a static
 * SVG document whose rendered pixels reflect that animation frame.
 */
export function materializeSvgFrameAtTime(svg: string, timeMs: number): string {
  let materialized = materializeSmilAtTime(svg, timeMs)
  if (!CSS_ANIMATION_RE.test(materialized)) {
    return materialized
  }
  const css = extractCssFromSvg(materialized)
  const keyframes = parseKeyframes(css)
  const bindings = parseAnimationBindings(css, keyframes)
  if (bindings.length === 0) {
    return materialized
  }
  const overrideRules: string[] = []
  for (const binding of bindings) {
    const stops = keyframes.get(binding.name)
    if (!stops || binding.durationMs <= 0) {
      continue
    }
    const elapsed = Math.max(0, timeMs - binding.delayMs)
    const cycleMs = binding.infinite
      ? elapsed % binding.durationMs
      : Math.min(elapsed, binding.durationMs)
    const pct = (cycleMs / binding.durationMs) * 100
    const evaluated = evaluateKeyframesAtPct(stops, pct, binding.timing)
    const decls = Object.entries(evaluated)
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ')
    if (decls) {
      overrideRules.push(`${binding.selector} { ${decls} }`)
    }
  }
  if (overrideRules.length === 0) {
    return materialized
  }
  const appendedCss = `\n${overrideRules.join('\n')}\n`
  materialized = materialized.replace(/<\/style>/iu, `${appendedCss}</style>`)
  return materialized
}
