export function browserBridgeErrnoDetails(
  error: unknown,
): { causeCode: string; syscall?: string | undefined } | undefined {
  const seen = new Set<object>()
  let current = error
  let result: { causeCode: string; syscall?: string | undefined } | undefined
  while (
    current !== null &&
    typeof current === 'object' &&
    !seen.has(current)
  ) {
    seen.add(current)
    const exception = current as NodeJS.ErrnoException
    // Keep only bounded operating-system error codes from nested causes.
    const causeCode =
      typeof exception.code === 'string' &&
      /^[A-Z][A-Z\d_]{0,63}$/u.test(exception.code)
        ? exception.code
        : undefined
    // Syscall names use a separate lowercase pattern and are optional.
    const syscall =
      typeof exception.syscall === 'string' &&
      /^[a-z][a-z\d_-]{0,31}$/u.test(exception.syscall)
        ? exception.syscall
        : undefined
    if (causeCode !== undefined) {
      result = { causeCode, ...(syscall ? { syscall } : {}) }
    }
    current = exception.cause
  }
  return result
}
