import os from 'node:os'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

export const LEGACY_BROWSER_BRIDGE_PROFILE_IDENTIFIER =
  'dev.vowen.vowen.browser-bridge.chrome'

export async function removeLegacyBrowserBridgeProfile(): Promise<boolean> {
  const user = os.userInfo().username
  const list = await spawn(
    '/usr/bin/profiles',
    ['list', '-type', 'configuration', '-user', user, '-output', 'stdout-xml'],
    { stdioString: true, throws: false, timeout: 10_000 },
  )
  if (list.code !== 0) {
    throw new Error(
      `Browser bridge profile inspection failed. Where: current user ${user}. Saw: profiles exit ${list.code}; wanted the installed profile list. Fix: inspect System Settings > General > Device Management, then retry ai:drive:setup.`,
    )
  }
  if (
    !list.stdout.includes(
      `<string>${LEGACY_BROWSER_BRIDGE_PROFILE_IDENTIFIER}</string>`,
    )
  ) {
    return false
  }
  const removal = await spawn(
    '/usr/bin/profiles',
    [
      'remove',
      '-identifier',
      LEGACY_BROWSER_BRIDGE_PROFILE_IDENTIFIER,
      '-user',
      user,
      '-forced',
    ],
    { stdioString: true, throws: false, timeout: 30_000 },
  )
  if (removal.code !== 0) {
    throw new Error(
      `Browser bridge profile migration failed. Where: ${LEGACY_BROWSER_BRIDGE_PROFILE_IDENTIFIER}. Saw: profiles exit ${removal.code}; wanted only the retired Keel profile removed. Fix: remove that exact profile in System Settings, then retry ai:drive:setup.`,
    )
  }
  return true
}
