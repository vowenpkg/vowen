export function hasBrowserProtocolKeys(
  value: Record<string, unknown>,
  required: readonly string[],
): boolean {
  const keys = Object.keys(value).toSorted()
  return (
    keys.length === required.length &&
    keys.every((key, index) => key === required.toSorted()[index])
  )
}

export function isBrowserProtocolString(
  value: unknown,
  options?: { maximum?: number | undefined } | undefined,
): value is string {
  const config = { __proto__: null, ...options }
  const { maximum = 512 } = config
  return (
    typeof value === 'string' && value.length > 0 && value.length <= maximum
  )
}
export function isBrowserProtocolObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}
