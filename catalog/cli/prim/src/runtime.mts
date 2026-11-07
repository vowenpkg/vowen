export function errorMessage(value) {
  return value instanceof Error ? value.message : String(value)
}
const defaultLogger = {
    log(value) {
      process.stdout.write(String(value) + '\n')
    },
}
export function getDefaultLogger() {
  return defaultLogger
}

/**
 * Reject the archived provider integration before source or filesystem work.
 */
export function assertStaticDisambiguation(aiDisambiguate?: boolean): void {
  if (aiDisambiguate) {
    throw new Error(
      'AI disambiguation is archived and unsupported by the copied static-only primordial tools. Omit aiDisambiguate or pass false.',
    )
  }
}
