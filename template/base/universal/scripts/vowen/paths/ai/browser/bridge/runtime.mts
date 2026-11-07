import os from 'node:os'
import path from 'node:path'

import { getFleetWheelhouseDir as getKeelDir } from '@fleet/lib-stable/paths/socket'

export function resolveGoogleChromeUserDataDir(homeDir: string): string {
  return path.join(
    homeDir,
    'Library',
    'Application Support',
    'Google',
    'Chrome',
  )
}

export const BROWSER_BRIDGE_RUNTIME_DIR = path.join(
  getKeelDir(),
  'browser-bridge',
)
export const KEEL_CHROME_PROFILE_DIR = path.join(
  getKeelDir(),
  'chrome',
  'profiles',
  'keel',
)
export const BROWSER_BRIDGE_LAST_FAILURE = path.join(
  BROWSER_BRIDGE_RUNTIME_DIR,
  'last-failure.json',
)
export const BROWSER_BRIDGE_LOCAL_ROOT = path.join(
  getKeelDir(),
  'chrome',
  'extensions',
  'browser-bridge',
  'installed',
)
export const BROWSER_BRIDGE_LOCAL_ACTIVE = path.join(
  BROWSER_BRIDGE_LOCAL_ROOT,
  'active',
)
export const BROWSER_BRIDGE_LOCAL_EXTENSION = path.join(
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  'extension',
)
export const BROWSER_BRIDGE_LOCAL_APP = path.join(
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  'Keel Browser Bridge.app',
)
export const BROWSER_BRIDGE_LOCAL_RECEIPT = path.join(
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  'bridge-build.json',
)
export const BROWSER_BRIDGE_RECEIPT_RELATIVE_PATH = path.join(
  'Contents',
  'Resources',
  'bridge-build.json',
)
export const BROWSER_BRIDGE_LOCAL_MANIFEST = path.join(
  resolveGoogleChromeUserDataDir(os.homedir()),
  'NativeMessagingHosts',
  'dev.vowen.vowen.browser_bridge.json',
)
export const BROWSER_BRIDGE_LOCAL_MANIFESTS = [
  BROWSER_BRIDGE_LOCAL_MANIFEST,
  path.join(
    KEEL_CHROME_PROFILE_DIR,
    'NativeMessagingHosts',
    path.basename(BROWSER_BRIDGE_LOCAL_MANIFEST),
  ),
] as const
