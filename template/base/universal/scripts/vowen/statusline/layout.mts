export interface StatuslinePart {
  readonly id: string
  readonly text: string
  readonly compact?: string | undefined
  readonly priority: number
}

// OSC links end with BEL or ST; CSI sequences end with one command character.
const TERMINAL_ESCAPES =
  /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~])/g
const COMBINING_MARK = /\p{Mark}/u

export function statuslinePlainText(text: string): string {
  return text
    .replace(TERMINAL_ESCAPES, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
}

function zeroWidthCodePoint(code: number, character: string): boolean {
  return (
    COMBINING_MARK.test(character) ||
    code === 0x20_0d ||
    (code >= 0x20_0b && code <= 0x20_0f) ||
    (code >= 0x20_2a && code <= 0x20_2e) ||
    (code >= 0x20_60 && code <= 0x20_6f) ||
    (code >= 0xfe_00 && code <= 0xfe_0f) ||
    (code >= 0x1_f3_fb && code <= 0x1_f3_ff) ||
    (code >= 0xe_00_00 && code <= 0xe_0f_ff)
  )
}

const WIDE_CODE_POINT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x11_00, 0x11_5f],
  [0x23_1a, 0x23_1b],
  [0x23_29, 0x23_2a],
  [0x23_e9, 0x23_ec],
  [0x23_f0, 0x23_f0],
  [0x23_f3, 0x23_f3],
  [0x25_fd, 0x25_fe],
  [0x26_14, 0x26_15],
  [0x26_48, 0x26_53],
  [0x26_7f, 0x26_7f],
  [0x26_93, 0x26_93],
  [0x26_a1, 0x26_a1],
  [0x26_aa, 0x26_ab],
  [0x26_bd, 0x26_be],
  [0x26_c4, 0x26_c5],
  [0x26_ce, 0x26_ce],
  [0x26_d4, 0x26_d4],
  [0x26_ea, 0x26_ea],
  [0x26_f2, 0x26_f3],
  [0x26_f5, 0x26_f5],
  [0x26_fa, 0x26_fa],
  [0x26_fd, 0x26_fd],
  [0x27_05, 0x27_05],
  [0x27_0a, 0x27_0b],
  [0x27_28, 0x27_28],
  [0x27_4c, 0x27_4c],
  [0x27_4e, 0x27_4e],
  [0x27_53, 0x27_57],
  [0x27_95, 0x27_97],
  [0x27_b0, 0x27_b0],
  [0x27_bf, 0x27_bf],
  [0x2b_1b, 0x2b_1c],
  [0x2b_50, 0x2b_50],
  [0x2b_55, 0x2b_55],
  [0x2e_80, 0x30_3e],
  [0x30_40, 0xa4_cf],
  [0xa9_60, 0xa9_7c],
  [0xac_00, 0xd7_a3],
  [0xf9_00, 0xfa_ff],
  [0xfe_10, 0xfe_19],
  [0xfe_30, 0xfe_6f],
  [0xff_01, 0xff_60],
  [0xff_e0, 0xff_e6],
  [0x1_f0_00, 0x1_fa_ff],
  [0x2_00_00, 0x3_ff_fd],
]

function wideCodePoint(code: number): boolean {
  return WIDE_CODE_POINT_RANGES.some(
    ([start, end]) => code >= start && code <= end,
  )
}

function statuslineClusters(
  text: string,
): Array<{ text: string; width: number }> {
  const clusters: Array<{ text: string; width: number }> = []
  let joined = false
  let regional = false
  for (const character of statuslinePlainText(text)) {
    const code = character.codePointAt(0)!
    const zero = zeroWidthCodePoint(code, character)
    const isRegional = code >= 0x1_f1_e6 && code <= 0x1_f1_ff
    const previous = clusters.at(-1)
    if (previous && (zero || joined || (regional && isRegional))) {
      previous.text += character
      if (joined || code === 0xfe_0f || (regional && isRegional)) {
        previous.width = Math.max(previous.width, 2)
      }
    } else {
      clusters.push({
        text: character,
        width: zero ? 0 : wideCodePoint(code) ? 2 : 1,
      })
    }
    joined = code === 0x20_0d
    regional = isRegional && !regional
  }
  return clusters
}

export function statuslineCellWidth(text: string): number {
  return statuslineClusters(text).reduce(
    (width, cluster) => width + cluster.width,
    0,
  )
}

export function truncateStatuslineText(text: string, columns: number): string {
  const limit = Math.max(0, Math.floor(columns))
  const clusters = statuslineClusters(text)
  if (clusters.reduce((width, cluster) => width + cluster.width, 0) <= limit) {
    return clusters.map(cluster => cluster.text).join('')
  }
  if (limit === 0) {
    return ''
  }
  let result = ''
  let width = 0
  for (const cluster of clusters) {
    if (width + cluster.width > limit - 1) {
      break
    }
    result += cluster.text
    width += cluster.width
  }
  return `${result}…`
}

export function fitStatuslineParts(
  parts: readonly StatuslinePart[],
  options: { columns?: number | undefined } = {},
): StatuslinePart[] {
  const { columns = 120 } = options
  const limit = Number.isFinite(columns)
    ? Math.max(1, Math.floor(columns))
    : 120
  const expanded = parts.map(part => ({ __proto__: null, ...part }))
  const fullWidth =
    expanded.reduce(
      (width, part) => width + statuslineCellWidth(part.text),
      0,
    ) +
    Math.max(0, expanded.length - 1) * 3
  if (fullWidth <= limit) {
    return expanded
  }
  const compact = parts.map(part => ({
    __proto__: null,
    ...part,
    text: part.compact ?? part.text,
  }))
  const ranked = compact
    .map((part, index) => ({ __proto__: null, part, index }))
    .toSorted(
      (left, right) =>
        right.part.priority - left.part.priority || left.index - right.index,
    )
  if (ranked.length > 0 && statuslineCellWidth(ranked[0]!.part.text) > limit) {
    return [
      {
        ...ranked[0]!.part,
        text: truncateStatuslineText(ranked[0]!.part.text, limit),
      },
    ]
  }
  const selected = new Set<number>()
  let width = 0
  for (const { part, index } of ranked) {
    const nextWidth =
      statuslineCellWidth(part.text) + (selected.size > 0 ? 3 : 0)
    if (width + nextWidth <= limit) {
      selected.add(index)
      width += nextWidth
    }
  }
  return [...selected]
    .toSorted((left, right) => left - right)
    .map(index => compact[index]!)
}
