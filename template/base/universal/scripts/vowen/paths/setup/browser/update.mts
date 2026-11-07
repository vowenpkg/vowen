import os from 'node:os'
import path from 'node:path'

import {
  BROWSER_BRIDGE_LOCAL_ROOT,
  BROWSER_BRIDGE_RUNTIME_DIR,
} from '../../ai/browser/bridge/runtime.mts'

export const BROWSER_BRIDGE_PENDING_ROOT = path.join(
  BROWSER_BRIDGE_RUNTIME_DIR,
  'pending',
)
export const BROWSER_BRIDGE_PENDING_ACTIVE = path.join(
  BROWSER_BRIDGE_PENDING_ROOT,
  'active',
)
export const BROWSER_BRIDGE_PENDING_UPDATE = path.join(
  BROWSER_BRIDGE_PENDING_ROOT,
  'update.json',
)
export const BROWSER_BRIDGE_PENDING_PREVIOUS = path.join(
  BROWSER_BRIDGE_LOCAL_ROOT,
  'previous',
)
export const BROWSER_BRIDGE_RETRY_SERVICE_ROOT = path.join(
  BROWSER_BRIDGE_RUNTIME_DIR,
  'retry-service',
)
export const BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE = path.join(
  BROWSER_BRIDGE_RETRY_SERVICE_ROOT,
  'active',
)
export const BROWSER_BRIDGE_RETRY_SERVICE_ENTRY = path.join(
  BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE,
  'retry.generated.mjs',
)
export const BROWSER_BRIDGE_RETRY_SERVICE_PLIST = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  'dev.vowen.vowen.browser_bridge.retry.plist',
)
export const BROWSER_BRIDGE_RETRY_SERVICE_LOG = path.join(
  BROWSER_BRIDGE_RETRY_SERVICE_ROOT,
  'retry.log',
)
