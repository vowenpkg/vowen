/**
 * @file Detect exact Vowen PURL Guard shim markers.
 */

export function isPurlGuardTlsWrapperEnvironment(
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    env['VOWEN_PURL_GUARD_ACTIVE_PNPM'] === '1' ||
    env['VOWEN_PURL_GUARD_ACTIVE_CARGO'] === '1'
  )
}
