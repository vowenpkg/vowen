import type { CommentUnit } from './types.mts'

export interface CommentEvidence {
  readonly id: string
  readonly text: string
}

export function commentContext(
  unit: CommentUnit,
  source: string,
  options?: { radius?: number | undefined } | undefined,
): readonly CommentEvidence[] {
  const configuration = { __proto__: null, ...options }
  const { radius = 8 } = configuration

  const lines = source.split(/\r?\n/u)
  const start = Math.max(0, unit.line - radius - 1)
  const end = Math.min(lines.length, unit.line + radius)
  return lines.slice(start, end).map((text, offset) => ({
    __proto__: null,
    id: `L${start + offset + 1}`,
    text: text.slice(0, 1024),
  }))
}
