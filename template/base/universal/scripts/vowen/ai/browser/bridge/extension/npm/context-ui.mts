import { extensionChrome } from '../chrome.mts'
import {
  clearNpmContext,
  readNpmContext,
  refreshNpmContext,
  statusNpmContext,
} from './context/controller.mts'
import type { BrowserBridgeRequest } from '../types.mts'
import { browserActivationEnabled } from '../activation.mts'

export async function dispatchNpmContextRequest(request: BrowserBridgeRequest) {
  if (
    !browserActivationEnabled() &&
    ['npm.context.clear', 'npm.context.refresh'].includes(request.operation)
  ) {
    throw new Error('BROWSER_BRIDGE_DISABLED')
  }
  switch (request.operation) {
    case 'npm.context.clear':
      await clearNpmContext()
      break
    case 'npm.context.refresh':
      if (
        !Number.isSafeInteger(request.payload.tabId) ||
        request.payload.tabId! < 0
      ) {
        throw new Error('INVALID_TAB')
      }
      await refreshNpmContext(request.payload.tabId!)
      break
    case 'npm.context.read':
      return await readNpmContext()
    case 'npm.context.status':
      break
    default:
      throw new Error('UNSUPPORTED_CONTEXT_OPERATION')
  }
  return await statusNpmContext()
}

export function installNpmContextViewListener(): void {
  extensionChrome.runtime.onMessage.addListener(
    (message, sender, sendResponse) => {
      if (message['operation'] !== 'npm.context.view') {
        return
      }
      if (sender.id !== extensionChrome.runtime.id || !sender.url) {
        return
      }
      const senderUrl = new URL(sender.url)
      const extensionUrl = new URL(extensionChrome.runtime.getURL('panel.html'))
      if (
        senderUrl.protocol !== extensionUrl.protocol ||
        senderUrl.host !== extensionUrl.host ||
        !['/panel.html', '/route.html'].includes(senderUrl.pathname)
      ) {
        return
      }
      const action = message['action']
      if (!['status', 'refresh', 'clear'].includes(String(action))) {
        return
      }
      async function handleView() {
        if (
          !browserActivationEnabled() &&
          ['clear', 'refresh'].includes(String(action))
        ) {
          return {
            __proto__: null,
            state: 'unavailable',
            lastError: 'Browser bridge is Off.',
          }
        }
        if (action === 'clear') {
          await clearNpmContext()
        }
        if (action === 'refresh') {
          const status = await statusNpmContext()
          if (typeof status['tabId'] !== 'number') {
            return {
              __proto__: null,
              state: 'unavailable',
              lastError: 'Visit npm to refresh.',
            }
          }
          await refreshNpmContext(status['tabId'])
        }
        return await statusNpmContext()
      }
      void handleView().then(sendResponse, () =>
        sendResponse({ state: 'error', lastError: 'Context unavailable.' }),
      )
      return true
    },
  )
}
