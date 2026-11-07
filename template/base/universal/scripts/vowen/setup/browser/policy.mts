import { access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  BROWSER_BRIDGE_EXTENSION_ID,
  BROWSER_BRIDGE_NATIVE_HOST,
} from '../../ai/browser/bridge/policy.mts'

const MANAGED_POLICY_PATHS = Object.freeze([
  '/Library/Managed Preferences/com.google.Chrome.plist',
  path.join(
    '/Library',
    'Managed Preferences',
    os.userInfo().username,
    'com.google.Chrome.plist',
  ),
])

export interface BrowserBridgeLocalPolicyResult {
  errors: string[]
  inspected: string[]
  valid: boolean
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function extensionSettingsBlockBrowserBridge(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false
  }
  const specific = value[BROWSER_BRIDGE_EXTENSION_ID]
  const selected = isPlainObject(specific) ? specific : value['*']
  return (
    isPlainObject(selected) &&
    (selected['installation_mode'] === 'blocked' ||
      selected['installation_mode'] === 'removed')
  )
}

function legacyExtensionPolicyBlocksBrowserBridge(
  value: Record<string, unknown>,
): boolean {
  const extensionSettings = value['ExtensionSettings']
  const specific = isPlainObject(extensionSettings)
    ? extensionSettings[BROWSER_BRIDGE_EXTENSION_ID]
    : undefined
  const blocklist = stringList(value['ExtensionInstallBlocklist'])
  const allowlist = stringList(value['ExtensionInstallAllowlist'])
  return (
    !isPlainObject(specific) &&
    (blocklist.includes('*') ||
      blocklist.includes(BROWSER_BRIDGE_EXTENSION_ID)) &&
    !allowlist.includes(BROWSER_BRIDGE_EXTENSION_ID)
  )
}

function nativePolicyBlocksBrowserBridge(
  value: Record<string, unknown>,
): boolean {
  const blocklist = stringList(value['NativeMessagingBlocklist'])
  const allowlist = stringList(value['NativeMessagingAllowlist'])
  return (
    (blocklist.includes(BROWSER_BRIDGE_NATIVE_HOST) ||
      blocklist.includes('*')) &&
    !allowlist.includes(BROWSER_BRIDGE_NATIVE_HOST)
  )
}

export function validateBrowserBridgeLocalPolicy(value: unknown): string[] {
  if (!isPlainObject(value)) {
    return []
  }
  const errors: string[] = []
  if (
    value['ExtensionDeveloperModeSettings'] === 1 ||
    (value['ExtensionDeveloperModeSettings'] === undefined &&
      value['DeveloperToolsAvailability'] === 2)
  ) {
    errors.push('Chrome extension developer mode is disabled')
  }
  if (value['NativeMessagingUserLevelHosts'] === false) {
    errors.push('Chrome user-level native messaging hosts are disabled')
  }
  if (nativePolicyBlocksBrowserBridge(value)) {
    errors.push('Keel native messaging host is blocked')
  }
  const extensionSettings = value['ExtensionSettings']
  if (legacyExtensionPolicyBlocksBrowserBridge(value)) {
    errors.push('unpacked Keel extension installation is blocked')
  }
  if (extensionSettingsBlockBrowserBridge(extensionSettings)) {
    errors.push('Keel extension is blocked by ExtensionSettings')
  }
  const allowedTypes = stringList(value['ExtensionAllowedTypes'])
  if (allowedTypes.length > 0 && !allowedTypes.includes('extension')) {
    errors.push('Chrome policy excludes extension install types')
  }
  return errors
}

async function readPolicyFile(target: string): Promise<unknown | undefined> {
  try {
    await access(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  const result = await spawn(
    '/usr/bin/plutil',
    ['-convert', 'json', '-o', '-', target],
    { stdioString: true, throws: false, timeout: 10_000 },
  )
  if (result.code !== 0) {
    throw new Error(
      `Browser bridge policy inspection failed. Where: ${target}. Saw: plutil exit ${result.code}; wanted readable effective Chrome policy. Fix: inspect chrome://policy with the device administrator.`,
    )
  }
  return JSON.parse(result.stdout)
}

export async function inspectBrowserBridgeLocalPolicy(): Promise<BrowserBridgeLocalPolicyResult> {
  const inspected: string[] = []
  const errors: string[] = []
  for (const target of MANAGED_POLICY_PATHS) {
    const value = await readPolicyFile(target)
    if (value !== undefined) {
      inspected.push(target)
      errors.push(...validateBrowserBridgeLocalPolicy(value))
    }
  }
  return { errors: [...new Set(errors)], inspected, valid: errors.length === 0 }
}
