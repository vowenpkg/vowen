export function parseJudgmentRetryAfter(
  value: string | null,
  options?: { now?: number | undefined } | undefined,
): number | undefined {
  const configuration = { __proto__: null, ...options }
  const { now = Date.now() } = configuration

  if (value === null) {
    return undefined
  }
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 24 * 60 * 60 * 1000)
  }
  const date = Date.parse(value)
  return Number.isFinite(date)
    ? Math.min(Math.max(0, date - now), 24 * 60 * 60 * 1000)
    : undefined
}
