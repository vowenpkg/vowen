import path from 'node:path'
import process from 'node:process'

export function browserBridgeSmokeLauncher(
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (environment['KEEL_BROWSER_BRIDGE_SMOKE'] !== '1') {
    return undefined
  }
  const launcher = environment['KEEL_BROWSER_BRIDGE_SMOKE_LAUNCHER']
  return launcher && path.isAbsolute(launcher) ? launcher : undefined
}
