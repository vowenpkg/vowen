import { extensionChrome } from './chrome.mts'
import { startBrowserToolbarAction } from './activation.mts'
import { startBrowserBridgeConnection } from './connection.mts'
import { startBrowserMaintenanceConnection } from './maintenance-connection.mts'
import { registerNpmContextCapture } from './npm/context/controller.mts'
import { installRuntimeListener } from './runtime/messages.mts'

export { clearStoredHelpHistory } from './runtime/help.mts'

if (typeof extensionChrome !== 'undefined') {
  startBrowserToolbarAction()
  startBrowserMaintenanceConnection()
}

const bridgeConnection =
  typeof extensionChrome === 'undefined'
    ? undefined
    : startBrowserBridgeConnection()

if (typeof extensionChrome !== 'undefined') {
  registerNpmContextCapture()
  installRuntimeListener(
    () => bridgeConnection?.restoreSessions() ?? Promise.resolve(),
  )
}
