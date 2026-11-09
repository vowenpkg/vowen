import { errorMessage } from '../../../../setup/lib/error-message.mjs'
import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeChrome } from './chrome.mts'
import {
  BROWSER_BRIDGE_EXTENSION_ID,
  ONE_PASSWORD_EXTENSION_ID,
} from '../policy.mts'

export interface BrowserExtensionReadiness {
  keel: 'enabled' | 'disabled' | 'missing' | 'unavailable'
  onePassword: 'enabled' | 'disabled' | 'missing' | 'unavailable'
  uiMode: 'toolbar-toggle' | 'unsupported'
  helpUi: 'unavailable'
  maintenanceTarget?: BrowserMaintenanceTarget | undefined
}

export interface BrowserMaintenanceTarget {
  browserId: string
  windowId: number
  tabId: number
  url: string
}

type BrowserBridgeManifest = ReturnType<
  typeof extensionChrome.runtime.getManifest
>

function toolbarContentScriptsArePassive(
  manifest: BrowserBridgeManifest,
): boolean {
  const contentScripts = manifest.content_scripts ?? []
  return (
    contentScripts.length === 1 &&
    contentScripts.every(
      script =>
        script.js?.length === 1 &&
        script.js[0]?.startsWith('npm-visit.') === true &&
        script.css === undefined &&
        script.matches?.length === 1 &&
        script.matches[0] === 'https://www.npmjs.com/*' &&
        script.all_frames === false &&
        script.run_at === 'document_idle',
    )
  )
}

function browserToolbarToggleIsSupported(
  manifest: BrowserBridgeManifest,
  action: BrowserBridgeChrome['action'],
): boolean {
  const defaultIcon = manifest.action?.default_icon
  return Boolean(
    action &&
    typeof action.onClicked.addListener === 'function' &&
    typeof action.setIcon === 'function' &&
    typeof action.setTitle === 'function' &&
    manifest.action &&
    manifest.action.default_popup === undefined &&
    manifest.side_panel === undefined &&
    defaultIcon &&
    defaultIcon[16] === 'icons/shield-16.png' &&
    defaultIcon[32] === 'icons/shield-32.png' &&
    toolbarContentScriptsArePassive(manifest),
  )
}

async function resolveMaintenanceTarget(
  browserId: string | undefined,
): Promise<BrowserMaintenanceTarget | undefined> {
  if (typeof browserId !== 'string' || browserId.length === 0) {
    return undefined
  }
  const url = `chrome://extensions/?id=${BROWSER_BRIDGE_EXTENSION_ID}`
  try {
    const tabs = await extensionChrome.tabs.query({})
    const matches = tabs.filter(tab => tab.url === url)
    if (matches.length !== 1) {
      return undefined
    }
    const { 0: tab } = matches
    if (
      tab === undefined ||
      tab.url !== url ||
      typeof tab.id !== 'number' ||
      !Number.isSafeInteger(tab.id) ||
      tab.id <= 0 ||
      !Number.isSafeInteger(tab.windowId) ||
      tab.windowId <= 0
    ) {
      return undefined
    }
    return {
      browserId,
      windowId: tab.windowId,
      tabId: tab.id,
      url,
    }
  } catch {
    return undefined
  }
}

async function requiredExtensionState(
  id: string,
): Promise<BrowserExtensionReadiness['keel']> {
  if (!extensionChrome.management) {
    return 'unavailable'
  }
  try {
    const extension = await extensionChrome.management.get(id)
    return extension.enabled ? 'enabled' : 'disabled'
  } catch (error) {
    return /permission|denied|not allowed/iu.test(errorMessage(error))
      ? 'unavailable'
      : 'missing'
  }
}

export async function inspectRequiredExtensions(
  options: { browserId?: string | undefined } = {},
): Promise<BrowserExtensionReadiness> {
  const { browserId } = options
  if (extensionChrome.runtime.id !== BROWSER_BRIDGE_EXTENSION_ID) {
    return {
      keel: 'missing',
      onePassword: 'unavailable',
      uiMode: 'unsupported',
      helpUi: 'unavailable',
    }
  }
  const manifest = extensionChrome.runtime.getManifest()
  const toolbarToggleSupported = browserToolbarToggleIsSupported(
    manifest,
    extensionChrome.action,
  )
  const {
    0: keel,
    1: onePassword,
    2: target,
  } = await Promise.all([
    requiredExtensionState(extensionChrome.runtime.id),
    requiredExtensionState(ONE_PASSWORD_EXTENSION_ID),
    resolveMaintenanceTarget(browserId),
  ])
  return {
    keel,
    onePassword,
    uiMode: toolbarToggleSupported ? 'toolbar-toggle' : 'unsupported',
    helpUi: 'unavailable',
    ...(target ? { maintenanceTarget: target } : {}),
  }
}

export function requiredExtensionsFailure(
  readiness: BrowserExtensionReadiness,
): string | undefined {
  if (
    readiness.vowen === 'unavailable' ||
    readiness.onePassword === 'unavailable'
  ) {
    return 'EXTENSION_INSPECTION_UNAVAILABLE'
  }
  if (readiness.vowen !== 'enabled') {
    return readiness.vowen === 'disabled'
      ? 'KEEL_EXTENSION_DISABLED'
      : 'KEEL_EXTENSION_MISMATCH'
  }
  if (readiness.onePassword !== 'enabled') {
    return readiness.onePassword === 'disabled'
      ? 'ONEPASSWORD_EXTENSION_DISABLED'
      : 'ONEPASSWORD_EXTENSION_MISSING'
  }
  if (readiness.uiMode !== 'toolbar-toggle') {
    return 'KEEL_TOOLBAR_TOGGLE_UNAVAILABLE'
  }
  return undefined
}
