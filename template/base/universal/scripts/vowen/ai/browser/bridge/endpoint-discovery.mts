import { lstat, opendir } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import process from 'node:process'

import {
  browserBridgeRuntimeGenerationPrefix,
  ensureBrowserBridgeRuntime,
} from './runtime.mts'
import { BROWSER_BRIDGE_RUNTIME_DIR } from '../../../paths/ai/browser/bridge/runtime.mts'
import { isVerifiedBrowserBridgeEndpointSentinel } from './native/endpoint/recovery.mts'

const BROWSER_BRIDGE_DISCOVERY_MAX_ENTRIES = 256

export interface BrowserBridgeDiscoveredEndpoint {
  readonly __proto__?: null | undefined
  path: string
  dev: number
  ino: number
}

interface BrowserBridgeSentinelVerification {
  readonly __proto__?: null | undefined
  info: Stats | undefined
  verified: boolean
}

function browserBridgeDiscoveryError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function isTransientSentinelReadError(error: unknown): boolean {
  return (
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      ['ENOENT', 'KEEL_BROWSER_ENDPOINT_RECOVERY_RECORD_MISSING'].includes(
        String(error.code),
      )) ||
    (error instanceof Error && error.cause instanceof SyntaxError)
  )
}

function browserBridgeDiscoveryUnsafeEndpoint(): Error {
  return browserBridgeDiscoveryError(
    'KEEL_BROWSER_DISCOVERY_ENDPOINT_UNSAFE',
    'Browser bridge runtime contains an unsafe matching endpoint.',
  )
}

function isPrivateBrowserBridgeEndpointDirectory(info: Stats): boolean {
  return info.uid === process.getuid?.() && (info.mode & 0o777) === 0o700
}

async function refreshBrowserBridgeSentinelInfo(
  endpoint: string,
  previous: Stats,
): Promise<Stats | undefined> {
  const updatedInfo = await lstat(endpoint).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    },
  )
  if (!updatedInfo) {
    return undefined
  }
  if (
    updatedInfo.dev !== previous.dev ||
    updatedInfo.ino !== previous.ino ||
    !updatedInfo.isDirectory()
  ) {
    throw browserBridgeDiscoveryError(
      'KEEL_BROWSER_DISCOVERY_ENDPOINT_CHANGED',
      'Browser bridge endpoint changed during sentinel verification.',
    )
  }
  if (!isPrivateBrowserBridgeEndpointDirectory(updatedInfo)) {
    throw browserBridgeDiscoveryUnsafeEndpoint()
  }
  return updatedInfo
}

async function verifyBrowserBridgeEndpointSentinel(
  endpoint: string,
  initialInfo: Stats,
): Promise<BrowserBridgeSentinelVerification> {
  let info = initialInfo
  for (let retry = 0; retry < 2; retry += 1) {
    try {
      if (await isVerifiedBrowserBridgeEndpointSentinel(endpoint, info)) {
        return { __proto__: null, info, verified: true }
      }
    } catch (error) {
      if (!isTransientSentinelReadError(error) || retry === 1) {
        throw error
      }
    }
    if (retry === 1) {
      break
    }
    await delay(25)
    const updatedInfo = await refreshBrowserBridgeSentinelInfo(endpoint, info)
    if (!updatedInfo) {
      return { __proto__: null, info: undefined, verified: false }
    }
    info = updatedInfo
  }
  return { __proto__: null, info, verified: false }
}

async function inspectBrowserBridgeDirectoryEndpoint(
  endpoint: string,
  info: Stats,
): Promise<Stats | undefined> {
  if (!isPrivateBrowserBridgeEndpointDirectory(info)) {
    throw browserBridgeDiscoveryUnsafeEndpoint()
  }
  const sentinel = await verifyBrowserBridgeEndpointSentinel(endpoint, info)
  if (sentinel.verified || !sentinel.info) {
    return undefined
  }
  if (sentinel.info.isDirectory()) {
    throw browserBridgeDiscoveryError(
      'KEEL_BROWSER_DISCOVERY_ENDPOINT_TRANSIENT',
      'Browser bridge endpoint teardown is still in progress.',
    )
  }
  if (!sentinel.info.isKeel()) {
    throw browserBridgeDiscoveryUnsafeEndpoint()
  }
  return sentinel.info
}

async function discoverBrowserBridgeEndpoint(
  root: string,
  name: string,
  prefix: string,
  candidatePattern: RegExp,
  sidecarPattern: RegExp,
): Promise<BrowserBridgeDiscoveredEndpoint | undefined> {
  if (!name.startsWith(prefix)) {
    return undefined
  }
  if (sidecarPattern.test(name)) {
    return undefined
  }
  if (!candidatePattern.test(name)) {
    throw browserBridgeDiscoveryError(
      'KEEL_BROWSER_DISCOVERY_NAME_UNSAFE',
      'Browser bridge runtime contains a malformed matching endpoint name.',
    )
  }
  const endpoint = path.join(root, name)
  let info = await lstat(endpoint).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (!info) {
    return undefined
  }
  if (info.isDirectory()) {
    info = await inspectBrowserBridgeDirectoryEndpoint(endpoint, info)
    if (!info) {
      return undefined
    }
  }
  if (
    !info.isKeel() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o600
  ) {
    throw browserBridgeDiscoveryUnsafeEndpoint()
  }
  return { __proto__: null, path: endpoint, dev: info.dev, ino: info.ino }
}

function assertSafeBrowserBridgeDiscoveryRoot(info: Stats): void {
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw browserBridgeDiscoveryError(
      'KEEL_BROWSER_DISCOVERY_ROOT_UNSAFE',
      'Browser bridge runtime root is unsafe.',
    )
  }
}

function assertUnchangedBrowserBridgeDiscoveryRoot(
  current: Stats,
  initial: Stats,
): void {
  if (
    !current.isDirectory() ||
    current.dev !== initial.dev ||
    current.ino !== initial.ino ||
    current.uid !== initial.uid ||
    (current.mode & 0o777) !== 0o700
  ) {
    throw browserBridgeDiscoveryError(
      'KEEL_BROWSER_DISCOVERY_ROOT_CHANGED',
      'Browser bridge runtime root changed during endpoint discovery.',
    )
  }
}

export async function discoverBrowserBridgeEndpoints(
  sourceFingerprint: string,
  options: { root?: string | undefined } = {},
): Promise<BrowserBridgeDiscoveredEndpoint[]> {
  const generation = browserBridgeRuntimeGenerationPrefix(sourceFingerprint)
  const root = options.root ?? BROWSER_BRIDGE_RUNTIME_DIR
  await ensureBrowserBridgeRuntime({ root, socket: '' })
  const rootInfo = await lstat(root)
  assertSafeBrowserBridgeDiscoveryRoot(rootInfo)
  const prefix = `bridge-${generation}-`
  // Match only generated socket names for this source generation.
  const candidatePattern = new RegExp(`^${prefix}[a-f\\d]{16}\\.sock$`, 'u')
  // Lock directories and recovery records are endpoint sidecars.
  const sidecarPattern = new RegExp(
    `^${prefix}[a-f\\d]{16}\\.sock\\.(?:lock|recovery\\.json)$`,
    'u',
  )
  const endpoints: BrowserBridgeDiscoveredEndpoint[] = []
  let entryCount = 0
  const directory = await opendir(root)
  for await (const entry of directory) {
    entryCount += 1
    if (entryCount > BROWSER_BRIDGE_DISCOVERY_MAX_ENTRIES) {
      throw browserBridgeDiscoveryError(
        'KEEL_BROWSER_DISCOVERY_ENTRY_LIMIT',
        'Browser bridge runtime contains too many entries to inspect safely.',
      )
    }
    const endpoint = await discoverBrowserBridgeEndpoint(
      root,
      entry.name,
      prefix,
      candidatePattern,
      sidecarPattern,
    )
    if (endpoint) {
      endpoints.push(endpoint)
    }
  }
  const currentRoot = await lstat(root)
  assertUnchangedBrowserBridgeDiscoveryRoot(currentRoot, rootInfo)
  return endpoints
}
