import { optimiseSvg } from '../gen/svg/optimize.mts'
import {
  chartBackground,
  chartColors,
  chartFrame,
  chartTextStyles,
  queryStateNote,
} from './chart-theme.mts'

export interface Measurement {
  category: string
  selector: string
  milliseconds: Array<number | null>
  errors: Array<string | null>
  samples?: number[][] | undefined
  mitataSamples?: number[][][] | undefined
  sampleIterations?: number[][] | undefined
}

export function escapeText(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function unitText(value: string) {
  return escapeText(value).replace(
    // Keep numeric punctuation, remove horizontal spacing, and dim only known unit suffixes.
    /(\d[\d,.]*)[ \t]*(%|B|GB|GiB|KB|KiB|MB|MiB|ms|ns|px|s|µs|×|μs)(?![a-zA-Z])/g,
    '$1<tspan class="unit">$2</tspan>',
  )
}

export function packageText(
  value: string,
  options: { names?: readonly string[] | undefined } = {},
) {
  const { names = [] } = options
  const packages = new Set([
    'nwsapi',
    'jsdom',
    ...names.map(name => name.split(' ')[0]!.toLowerCase()),
  ])
  return unitText(value).replace(
    /(?<![\w-])(?:@[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+|[a-zA-Z][a-zA-Z0-9_.-]*)(?![\w-])/g,
    name =>
      name.startsWith('@') || packages.has(name.toLowerCase())
        ? `<tspan class="package">${name.toLowerCase()}</tspan>`
        : name,
  )
}

export function splitCharts(rows: Measurement[]) {
  const groups = new Map<string, Measurement[]>()
  for (let i = 0, { length } = rows; i < length; i += 1) {
    const row = rows[i]!
    const group = groups.get(row.category) ?? []
    group.push(row)
    groups.set(row.category, group)
  }
  return Array.from(groups, ([category, group]) => {
    const charts: Array<{ name: string; rows: Measurement[] }> = []
    for (let offset = 0; offset < group.length; offset += 4) {
      charts.push({
        name: `${category}-${offset / 4 + 1}`,
        rows: group.slice(offset, offset + 4),
      })
    }
    return charts
  }).flat()
}

// Bars span the lowest labeled time to each value on a shared logarithmic axis.
export async function chart(
  title: string,
  names: string[],
  rows: Measurement[],
  provenance: string,
  options?: { revision?: string | undefined } | undefined,
) {
  const { revision = '' } = { ...options }
  if (!rows.length || rows.length > 4 || !names.length) {
    throw new RangeError(
      'A chart needs one to four selectors and at least one engine.',
    )
  }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!
    if (
      row.milliseconds.length !== names.length ||
      row.errors.length !== names.length ||
      row.milliseconds.some(
        (value, index) => row.errors[index] !== null && value !== null,
      ) ||
      row.milliseconds.some(
        value => value !== null && (!Number.isFinite(value) || value <= 0),
      )
    ) {
      throw new TypeError('Invalid benchmark measurements.')
    }
  }
  const note = packageText(provenance, { names }).replace(
    /`([^`]+)`/g,
    '<tspan class="code">$1</tspan>',
  )
  const colors = Array.from(
    names.keys(),
    index => chartColors[index % chartColors.length]!,
  )
  const times = rows.flatMap(row =>
    row.milliseconds.filter(value => value !== null),
  )
  const low = times.length ? Math.floor(Math.log10(Math.min(...times))) - 1 : -3
  const high = times.length
    ? Math.max(low + 1, Math.ceil(Math.log10(Math.max(...times))))
    : 0
  const position = (value: number) =>
    440 + ((Math.log10(value) - low) / (high - low)) * 480
  const axes = Array.from({ length: high - low + 1 }, (_, index) => {
    const value = 10 ** (low + index)
    const label =
      value < 1 ? `${Number((value * 1000).toPrecision(6))}μs` : `${value}ms`
    return `<text x="${440 + (index / (high - low)) * 480}" y="126" text-anchor="${index === 0 ? 'start' : index === high - low ? 'end' : 'middle'}" class="tick">${unitText(label)}</text>`
  }).join('')
  const groupHeight = 58 + names.length * 26
  const notesTop = Math.max(616, 150 + groupHeight * rows.length + 20)
  const height = Math.max(720, notesTop + 104)
  const body = rows
    .map((row, index) => {
      const top = 150 + index * groupHeight
      const fastest = Math.min(
        ...row.milliseconds.filter(value => value !== null),
      )
      return (
        `<text x="48" y="${top}" class="code selector">${escapeText(row.selector)}</text>` +
        names
          .map((name, series) => {
            const value = row.milliseconds[series] as number | null
            const y = top + 28 + series * 26
            const status =
              row.errors[series] ??
              (value === null
                ? 'not measured'
                : value < 0.1
                  ? `${(value * 1000).toFixed(2)}μs`
                  : `${value.toFixed(2)}ms`)
            const weight = value === fastest ? ' style="font-weight:700"' : ''
            return `<g><title>${escapeText(`${name}: ${row.selector}. ${status}`)}</title><text x="48" y="${y + 5}" class="code engine"${weight}>${escapeText(name.toLowerCase())}</text><path d="M440 ${y}h480" stroke="#223048" stroke-width="2"/>${value === null ? '' : `<rect class="bar" x="440" y="${y - 1}" width="${position(value) - 440}" height="2" fill="url(#series${series})"/>`}<text x="940" y="${y + 5}" class="time"${weight}>${unitText(status)}</text></g>`
          })
          .join('')
      )
    })
    .join('')
  return (
    (await optimiseSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${height}" viewBox="0 0 1100 ${height}" role="img"><title>${escapeText(title)}</title><desc>${escapeText(provenance)}. Median query times share a logarithmic scale. Bars span the lowest labeled time to each value; shorter bars are faster. Failed correctness checks have no timing.</desc><defs>${chartBackground}${colors.map(([start, end], index) => `<linearGradient id="series${index}"><stop stop-color="${start}"/><stop offset="1" stop-color="${end}"/></linearGradient>`).join('')}</defs><style>${chartTextStyles}.engine{font-size:16px}.selector{font-weight:600}.bar{animation:fade 750ms ease-out both}@keyframes fade{from{opacity:0}to{opacity:1}}@media(prefers-reduced-motion:reduce){.bar{animation:none}}</style>${chartFrame(height)}<text x="48" y="58" class="chart-title">${escapeText(title)}</text><text x="48" y="89" class="muted">Logarithmic time scale · Shorter bars are faster</text><text x="1052" y="89" text-anchor="end" class="muted">Warm queries · All results</text>${axes}${body}<path d="M48 ${notesTop - 38}H1052" stroke="#304159"/><text x="48" y="${notesTop}" class="muted">${queryStateNote}</text><text x="1052" y="${notesTop + 60}" text-anchor="end" class="muted note metadata">${note}${revision ? `<tspan fill="#75808e"> · ${escapeText(revision)}</tspan>` : ''}</text></svg>`,
    )) + '\n'
  )
}

export function agrees(
  actual: ArrayLike<Element>,
  expected: ArrayLike<Element>,
) {
  return (
    actual.length === expected.length &&
    Array.from(actual).every((node, index) => node === expected[index])
  )
}
