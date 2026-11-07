import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeRecord } from './chrome.mts'

export const browserHelpKey = 'keelBrowserHelp'

let browserHelpRecordWrite = Promise.resolve()

export async function storeBrowserHelpRecord(
  helpId: string,
  details: Record<string, unknown>,
) {
  const storedHelp = await extensionChrome.storage.local.get(browserHelpKey)
  const records: Record<string, unknown> =
    typeof storedHelp[browserHelpKey] === 'object' &&
    storedHelp[browserHelpKey] !== null
      ? { ...(storedHelp[browserHelpKey] as Record<string, unknown>) }
      : { __proto__: null }
  records[helpId] = details
  const recordIds = Object.keys(records)
  while (recordIds.length > 32) {
    delete records[recordIds.shift()!]
  }
  await extensionChrome.storage.local.set({ [browserHelpKey]: records })
}

export function mutateBrowserHelpRecord<Result>(
  helpId: string,
  update: (record: BrowserBridgeRecord) => Result,
): Promise<Result | undefined> {
  const result = browserHelpRecordWrite.then(async () => {
    const stored = await extensionChrome.storage.local.get(browserHelpKey)
    const records = stored[browserHelpKey]
    if (typeof records !== 'object' || records === null) {
      return undefined
    }
    const details = (records as BrowserBridgeRecord)[helpId]
    if (typeof details !== 'object' || details === null) {
      return undefined
    }
    const response = update(details as BrowserBridgeRecord)
    await extensionChrome.storage.local.set({ [browserHelpKey]: records })
    return response
  })
  browserHelpRecordWrite = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function waitForBrowserHelpRecords(): Promise<void> {
  return browserHelpRecordWrite
}
