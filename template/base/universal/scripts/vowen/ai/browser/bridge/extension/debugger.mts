import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeRecord } from './chrome.mts'

export type BrowserBridgeDebuggerMethod =
  | 'DOM.getDocument'
  | 'DOM.querySelector'
  | 'DOM.setFileInputFiles'

export async function sendBrowserBridgeDebuggerCommand(
  tabId: number,
  method: BrowserBridgeDebuggerMethod,
  options: { parameters?: BrowserBridgeRecord | undefined } = {},
): Promise<BrowserBridgeRecord> {
  const { parameters } = options
  return await extensionChrome.debugger.sendCommand(
    { tabId },
    method,
    parameters,
  )
}
