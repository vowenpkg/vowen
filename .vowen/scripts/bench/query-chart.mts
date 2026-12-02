import { openScratchRenderer } from '../ai/browser/scratch-renderer.mts'
import { optimiseSvg } from '../gen/svg/optimize.mts'
import { escapeText, packageText, unitText } from './charts.mts'
import {
  chartBackground,
  chartColors,
  chartFrame,
  chartTextStyles,
  noteCodeFont,
  noteFont,
} from './chart-theme.mts'

// Keep the NWSAPI renderer call shape so copied generators can use the same data.
export interface QueryChartInput {
  title?: string | undefined
  description?: string | undefined
  names: [string, string]
  rows: Array<{
    selector: string
    warm: [number, number]
    cold: [number, number]
  }>
  notes: Array<string | Array<string | { code: string }>>
  metadataStart?: number | undefined
  bottomPadding?: number | undefined
}

// Measure words in the same fonts as the SVG. Keep package names in code style.
export async function wrapQueryNotes(
  notes: QueryChartInput['notes'],
  options?: { breakBefore?: number[] | undefined } | undefined,
) {
  const { breakBefore = [] } = { ...options }
  const session = await openScratchRenderer({ headless: true })
  try {
    const { page } = session
    return await page.evaluate(
      ({
        notes: entries,
        noteFont: proseFont,
        codeFont: monoFont,
        breakBefore: boundaries,
      }) => {
        const context = document.createElement('canvas').getContext('2d')!
        const lines: Array<Array<string | { code: string }>> = [[]]
        let width = 0
        for (const [index, note] of entries.entries()) {
          if (width && boundaries.includes(index)) {
            lines.push([])
            width = 0
          }
          for (const part of typeof note === 'string' ? [note] : note) {
            const code = typeof part !== 'string'
            const words = (code ? part.code : part).match(/\S+/g) ?? []
            for (const word of words) {
              context.font = code ? monoFont : proseFont
              const wordWidth = context.measureText(word).width
              context.font = proseFont
              const spaceWidth = context.measureText(' ').width
              // The 1100px canvas has 48px padding on both sides.
              if (width && width + spaceWidth + wordWidth > 1004) {
                lines.push([])
                width = 0
              }
              const line = lines[lines.length - 1]!
              if (width) {
                line.push(' ')
                width += spaceWidth
              }
              line.push(code ? { code: word } : word)
              width += wordWidth
            }
          }
        }
        return lines
      },
      { notes, noteFont, codeFont: noteCodeFont, breakBefore },
    )
  } finally {
    await session.close()
  }
}

// Each engine uses the same logarithmic scale. Endpoints show warm and cold times.
// Note positions determine the canvas height, including space for descenders.
export async function queryChart({
  title = 'First matches',
  description = 'Cold and warm first-query times. Both engines use the same logarithmic scale; further left is faster.',
  names,
  rows,
  notes,
  bottomPadding = 40,
  metadataStart,
}: QueryChartInput) {
  if (
    names.length !== 2 ||
    !rows.length ||
    !notes.length ||
    !Number.isFinite(bottomPadding) ||
    bottomPadding < 0 ||
    (metadataStart !== undefined &&
      (!Number.isInteger(metadataStart) ||
        metadataStart < 0 ||
        metadataStart >= notes.length)) ||
    rows.some(row =>
      [row.warm, row.cold].some(
        values =>
          values.length !== 2 ||
          values.some(value => !Number.isFinite(value) || value <= 0),
      ),
    )
  ) {
    throw new RangeError(
      'Provide positive query times, notes, and nonnegative bottom padding.',
    )
  }
  const notesTop = 208 + rows.length * 64
  const isMetadata = (index: number) =>
    metadataStart !== undefined && index >= metadataStart
  const noteY = (index: number) =>
    notesTop + index * 23 + (isMetadata(index) ? 12 : 0)
  const height = noteY(notes.length - 1) + 5 + bottomPadding

  const times = rows
    .flatMap(row => [...row.warm, ...row.cold])
    .map(value => value * 1000)
  const low = Math.floor(Math.log10(Math.min(...times)))
  const high = Math.ceil(Math.log10(Math.max(...times)))
  const span = Math.max(1, high - low)
  const position = (value: number) =>
    ((Math.log10(value * 1000) - low) / span) * 650
  const colors = chartColors.slice(0, names.length)
  const gradients = colors
    .map(
      ([warm, cold], index) =>
        `<linearGradient id="series${index}"><stop stop-color="${warm}"/><stop offset="1" stop-color="${cold}"/></linearGradient>`,
    )
    .join('')
  const axes =
    names
      .map(
        (name, series) =>
          `<text x="${350 + series * 240}" y="65" class="code" style="fill:${colors[series]![0]}">● ${escapeText(name.toLowerCase())}</text>`,
      )
      .join('') +
    Array.from({ length: span + 1 }, (_, index) => {
      const value = 10 ** (low + index)
      const label = value >= 1000 ? `${value / 1000}ms` : `${value}μs`
      return `<text x="${350 + (index / span) * 650}" y="132" text-anchor="middle" class="tick">${unitText(label)}</text>`
    }).join('')
  const lines = rows
    .map((row, i) => {
      const y = 163 + i * 64
      const comparisons = (['cold', 'warm'] as const)
        .map((state, index) => {
          const ratio = row[state][1] / row[state][0]
          const faster = ratio >= 1
          const factor = faster ? ratio : 1 / ratio
          const label = `${state === 'warm' ? 'Warm' : 'Cold'} ${factor.toFixed(2)}× ${faster ? 'faster' : 'slower'}`
          return `<tspan dx="${index ? 24 : 0}" class="comparison" style="fill:${state === 'warm' ? '#ffc979' : '#80d7ff'}">${unitText(label)}</tspan>`
        })
        .join('')
      return (
        `<text x="48" y="${y + 10}" class="code">${escapeText(row.selector)}</text>` +
        `<text x="350" y="${y + 39}">${comparisons}</text>` +
        names
          .map((name, series) => {
            const x = 350
            const top = y + series * 12
            const warm = position(row.warm[series]!)
            const cold = position(row.cold[series]!)
            const summary = `Cold ${row.cold[series]!.toFixed(2)}ms · Warm ${(row.warm[series]! * 1000).toFixed(2)}μs`
            return `<g><title>${escapeText(`${name}: ${row.selector}. ${summary}`)}</title>
      <path d="M${x} ${top}h650" stroke="#223048" stroke-width="2"/>
      <rect x="${x}" y="${top - 5}" width="650" height="10" fill="transparent"/>
      <rect class="bar" x="${x + Math.min(warm, cold)}" y="${top - 1}" width="${Math.abs(cold - warm)}" height="2" fill="url(#series${series})" style="animation-delay:${i * 35}ms"/>
      <circle cx="${x + warm}" cy="${top}" r="3" fill="${colors[series]![0]}"/>
      <circle cx="${x + cold}" cy="${top}" r="3" fill="${colors[series]![1]}"/>
      </g>`
          })
          .join('')
      )
    })
    .join('')
  return (
    (await optimiseSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${height}" viewBox="0 0 1100 ${height}" role="img" aria-labelledby="title desc">
<title id="title">${escapeText(title)}</title>
<desc id="desc">${escapeText(description)}</desc>
<defs>${chartBackground}${gradients}</defs>
<style>
${chartTextStyles}
.tick,.comparison{font-size:16px}
.bar{transform-box:fill-box;transform-origin:left center;animation:grow 750ms cubic-bezier(.22,1,.36,1) 1 both}
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@media(prefers-reduced-motion:reduce){.bar{animation:none}}
</style>
${chartFrame(height)}
<text x="48" y="58" class="chart-title">${escapeText(title)}</text>
<text x="48" y="89" class="muted">Logarithmic scale · Further left is faster</text>
${axes}
${lines}
<path d="M48 ${notesTop - 38}H1052" stroke="#304159"/>
${notes.map((note, index) => `<text x="${isMetadata(index) ? 1052 : 48}" y="${noteY(index)}"${isMetadata(index) ? ' text-anchor="end"' : ''} class="muted note${isMetadata(index) ? ' metadata' : ''}">${(typeof note === 'string' ? [note] : note).map(part => (typeof part === 'string' ? packageText(part, { names }) : `<tspan class="code">${escapeText(part.code)}</tspan>`)).join('')}</text>`).join('')}
</svg>`)) + '\n'
  )
}
