/**
 * @file Detect exact Keel Firewall wrapper markers.
 */

export function isSfwTlsWrapperEnvironment(env: NodeJS.ProcessEnv): boolean {
  return (
    env['KEEL_SHIM_ACTIVE_PNPM'] === '1' ||
    env['KEEL_SHIM_ACTIVE_CARGO'] === '1'
  )
}
