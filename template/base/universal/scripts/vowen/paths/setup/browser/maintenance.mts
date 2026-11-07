import os from 'node:os'
import path from 'node:path'
import { BROWSER_BRIDGE_RUNTIME_DIR } from '../../ai/browser/bridge/runtime.mts'

export const BROWSER_MAINTENANCE_RUNTIME_DIR = path.join(
  BROWSER_BRIDGE_RUNTIME_DIR,
  'maintenance',
)
export const BROWSER_MAINTENANCE_LOCAL_ROOT = path.join(
  BROWSER_MAINTENANCE_RUNTIME_DIR,
  'host',
)
export const BROWSER_MAINTENANCE_LOCAL_ACTIVE = BROWSER_MAINTENANCE_LOCAL_ROOT
export const BROWSER_MAINTENANCE_LOCAL_APP = path.join(
  BROWSER_MAINTENANCE_LOCAL_ACTIVE,
  'Keel Browser Maintenance.app',
)
export const BROWSER_MAINTENANCE_LOCAL_LAUNCHER = path.join(
  BROWSER_MAINTENANCE_LOCAL_APP,
  'Contents',
  'MacOS',
  'browser-bridge-host',
)
export const BROWSER_MAINTENANCE_LOCAL_NODE = path.join(
  BROWSER_MAINTENANCE_LOCAL_APP,
  'Contents',
  'MacOS',
  'node',
)
export const BROWSER_MAINTENANCE_LOCAL_HOST = path.join(
  BROWSER_MAINTENANCE_LOCAL_APP,
  'Contents',
  'Resources',
  'maintenance-host.generated.mjs',
)
export const BROWSER_MAINTENANCE_LOCAL_MANIFEST = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Google',
  'Chrome',
  'NativeMessagingHosts',
  'dev.vowen.vowen.browser_maintenance.json',
)
