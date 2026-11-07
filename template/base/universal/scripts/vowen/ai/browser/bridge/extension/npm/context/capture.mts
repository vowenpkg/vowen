import type { BrowserBridgeChrome } from '../../chrome.mts'
import type { NpmContextDocument, NpmContextSender } from './types.mts'
import { NPM_CONTEXT_ORIGIN } from './types.mts'
import { inventoryProjectionKeys } from '../../../../../../registry/npm/account/inventory/projection.mts'

export function npmContextRoute(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  try {
    const url = new URL(value)
    if (url.origin !== NPM_CONTEXT_ORIGIN || url.username || url.password) {
      return undefined
    }
    return `${url.pathname}${url.searchParams.get('activeTab') === 'versions' ? '?activeTab=versions' : ''}`
  } catch {
    return undefined
  }
}

export async function validateNpmContextSender(
  chrome: BrowserBridgeChrome,
  sender: NpmContextSender,
): Promise<NpmContextDocument | undefined> {
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !sender.documentId ||
    sender.tab?.incognito ||
    typeof sender.tab?.id !== 'number'
  ) {
    return undefined
  }
  const route = npmContextRoute(sender.url)
  if (!route) {
    return undefined
  }
  const tab = await chrome.tabs.get(sender.tab.id)
  if (
    tab.incognito ||
    npmContextRoute(tab.url) !== route ||
    tab.url !== sender.url
  ) {
    return undefined
  }
  return {
    documentId: sender.documentId,
    route,
    tabId: sender.tab.id,
    windowId: tab.windowId,
  }
}

export function sampleNpmPageContext(keys: string[]) {
  let nodes = 0
  let bytes = 0
  let truncated = false
  const seen = new WeakSet<object>()
  function copy(value: unknown, depth: number): unknown {
    nodes += 1
    if (nodes > 4096 || depth > 10 || bytes > 96 * 1024) {
      truncated = true
      return undefined
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
      return value
    }
    if (value === null) {
      return value
    }
    if (typeof value === 'string') {
      if (value.length > 512) {
        truncated = true
        return undefined
      }
      bytes += value.length * 6
      return value
    }
    if (!value || typeof value !== 'object' || seen.has(value)) {
      return undefined
    }
    seen.add(value)
    return Array.isArray(value)
      ? copyArray(value, depth)
      : copyObject(value, depth)
  }
  function copyArray(value: unknown[], depth: number): unknown[] {
    if (value.length > 128) {
      truncated = true
    }
    const output: unknown[] = []
    for (let index = 0; index < Math.min(value.length, 128); index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (descriptor && 'value' in descriptor) {
        output.push(copy(descriptor.value, depth + 1))
      }
    }
    return output
  }
  function copyObject(value: object, depth: number): Record<string, unknown> {
    const output: Record<string, unknown> = { __proto__: null }
    for (
      let keyIndex = 0, keyCount = keys.length;
      keyIndex < keyCount;
      keyIndex += 1
    ) {
      const key = keys[keyIndex]!
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !('value' in descriptor)) {
        continue
      }
      bytes += key.length * 6
      const copied = copy(descriptor.value, depth + 1)
      if (copied !== undefined) {
        output[key] = copied
      }
    }
    return output
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      '__context__',
    )
    if (!descriptor || !('value' in descriptor)) {
      return { __proto__: null, available: false, truncated: false }
    }
    return {
      __proto__: null,
      available: true,
      context: copy(descriptor.value, 0),
      truncated,
    }
  } catch {
    return { __proto__: null, available: false, truncated: true }
  }
}

export async function captureNpmDocument(
  chrome: BrowserBridgeChrome,
  document: NpmContextDocument,
) {
  const { 0: injection } = await chrome.scripting.executeScript({
    args: [inventoryProjectionKeys()],
    func: sampleNpmPageContext,
    target: { tabId: document.tabId, documentIds: [document.documentId] },
    world: 'MAIN',
  })
  if (injection.documentId !== document.documentId) {
    return undefined
  }
  return injection.result
}
