import crypto from 'node:crypto'
import {
  browserExecutableArtifactFilename,
  browserWorkerManifestFilename,
} from './worker-artifact.mts'
import { browserBridgeCompatibilityIsSupported } from './compatibility.mts'
import type { BrowserBridgeCompatibility } from './compatibility.mts'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  BROWSER_BRIDGE_LOCAL_APP,
  BROWSER_BRIDGE_LOCAL_EXTENSION,
  BROWSER_BRIDGE_LOCAL_MANIFEST,
  BROWSER_BRIDGE_LOCAL_RECEIPT,
} from '../../../paths/ai/browser/bridge/runtime.mts'
import {
  BROWSER_BRIDGE_EXTENSION_ID,
  BROWSER_BRIDGE_NATIVE_HOST,
} from './policy.mts'
import { validateBrowserNodeRuntimeExecutable } from '../../../setup/browser/runtime/node-validation.mts'

export interface BrowserBridgeInstallation {
  app: string
  authorizer: string
  extensionId: string
  extensionPath: string
  host: string
  launcher: string
  manifest: string
  receipt: string
}

export function browserBridgeInstallation(): BrowserBridgeInstallation {
  return {
    app: BROWSER_BRIDGE_LOCAL_APP,
    authorizer: path.join(
      BROWSER_BRIDGE_LOCAL_APP,
      'Contents/MacOS/browser-bridge-authorizer',
    ),
    extensionId: BROWSER_BRIDGE_EXTENSION_ID,
    extensionPath: BROWSER_BRIDGE_LOCAL_EXTENSION,
    host: BROWSER_BRIDGE_NATIVE_HOST,
    launcher: path.join(
      BROWSER_BRIDGE_LOCAL_APP,
      'Contents/MacOS/browser-bridge-host',
    ),
    manifest: BROWSER_BRIDGE_LOCAL_MANIFEST,
    receipt: BROWSER_BRIDGE_LOCAL_RECEIPT,
  }
}

const INSTALL_FILES = Object.freeze([
  'Contents/Info.plist',
  'Contents/MacOS/browser-bridge-authorizer',
  'Contents/MacOS/browser-bridge-host',
  'Contents/MacOS/node',
  'Contents/Resources/native-host.generated.mjs',
])
const REQUIRED_EXTENSION_FILES = Object.freeze(['manifest.json'])

export interface BrowserBridgeInstallationReceipt {
  compatibility: BrowserBridgeCompatibility
  extensionFingerprint: string
  extensionId: string
  extensionFiles: Record<string, string>
  files: Record<string, string>
  host: string
  nodeVersion: string
  sourceFingerprint: string
  version: 1
}

export interface BrowserBridgeInstallResult {
  compatibility?: BrowserBridgeCompatibility | undefined
  errors: string[]
  fingerprint?: string | undefined
  sourceFingerprint?: string | undefined
  valid: boolean
}

function browserBridgeDigestRecordIsValid(
  value: unknown,
  names: readonly string[],
  allowAdditional = false,
): boolean {
  if (!isPlainObject(value)) {
    return false
  }
  const actualNames = Object.keys(value)
  return (
    (allowAdditional
      ? names.every(name => actualNames.includes(name)) &&
        actualNames.every(
          name =>
            normalizePath(name) === name &&
            !path.isAbsolute(name) &&
            name !== '..' &&
            !name.startsWith('../'),
        )
      : actualNames.toSorted().join(',') === names.toSorted().join(',')) &&
    Object.values(value).every(
      digest => typeof digest === 'string' && /^[a-f\d]{64}$/u.test(digest),
    )
  )
}

function browserBridgeFingerprintIsValid(value: unknown): boolean {
  return typeof value === 'string' && /^[a-f\d]{64}$/u.test(value)
}

function browserBridgeNodeVersionIsValid(value: unknown): value is string {
  return (
    typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(value)
  )
}

export function validateBrowserBridgeInstallationReceipt(
  value: unknown,
): string[] {
  const installation = browserBridgeInstallation()
  if (!isPlainObject(value)) {
    return ['browser bridge receipt is not an object']
  }
  const keys = Object.keys(value).toSorted().join(',')
  const checks: ReadonlyArray<readonly [boolean, string]> = [
    [
      keys ===
        'compatibility,extensionFiles,extensionFingerprint,extensionId,files,host,nodeVersion,sourceFingerprint,version',
      'browser bridge receipt fields are incorrect',
    ],
    [value['version'] === 1, 'browser bridge receipt is outdated'],
    [
      browserBridgeCompatibilityIsSupported(value['compatibility']),
      'browser bridge compatibility is unsupported',
    ],
    [
      value['extensionId'] === installation.extensionId,
      'browser bridge extension ID is incorrect',
    ],
    [
      value['host'] === installation.host,
      'browser bridge native host is incorrect',
    ],
    [
      browserBridgeNodeVersionIsValid(value['nodeVersion']),
      'browser bridge Node version is incorrect',
    ],
    [
      browserBridgeFingerprintIsValid(value['sourceFingerprint']),
      'browser bridge source fingerprint is incorrect',
    ],
    [
      browserBridgeFingerprintIsValid(value['extensionFingerprint']),
      'browser bridge extension fingerprint is incorrect',
    ],
    [
      browserBridgeDigestRecordIsValid(value['files'], INSTALL_FILES),
      'browser bridge file hashes are incorrect',
    ],
    [
      browserBridgeDigestRecordIsValid(
        value['extensionFiles'],
        REQUIRED_EXTENSION_FILES,
        true,
      ),
      'extension file hashes are incorrect',
    ],
  ]
  return checks.filter(([valid]) => !valid).map(([, message]) => message)
}

export async function browserBridgeExtensionFiles(
  root: string,
): Promise<string[]> {
  const files: string[] = []
  async function visit(directory: string, relativeDirectory: string) {
    const directoryError = await verifyBrowserBridgeDirectory(directory)
    if (directoryError) {
      throw new Error(directoryError)
    }
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = normalizePath(path.join(relativeDirectory, entry.name))
      const target = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(target, relative)
      } else if (entry.isFile()) {
        files.push(relative)
      } else {
        throw new Error(`${target} is linked or not a regular file`)
      }
    }
  }
  await visit(root, '')
  return files.toSorted()
}

async function readSecureBrowserBridgeFile(target: string): Promise<Buffer> {
  const details = await lstat(target).catch(() => undefined)
  if (
    !details?.isFile() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid?.() ||
    (details.mode & 0o022) !== 0
  ) {
    throw new Error(
      `${target} is linked, shared, foreign, or not a regular file`,
    )
  }
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const current = await handle.stat()
    if (
      current.dev !== details.dev ||
      current.ino !== details.ino ||
      current.uid !== details.uid ||
      current.mode !== details.mode
    ) {
      throw new Error(`${target} changed during verification`)
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function browserBridgePackagedFingerprint(
  root: string,
): Promise<string> {
  const chunks: Buffer[] = []
  for (const relative of await browserBridgeExtensionFiles(root)) {
    let bytes = await readSecureBrowserBridgeFile(path.join(root, relative))
    if (relative === 'manifest.json') {
      const manifest: unknown = JSON.parse(bytes.toString('utf8'))
      if (!isPlainObject(manifest)) {
        throw new Error(
          'Browser bridge package is invalid. Where: staged manifest. Saw: a non-object value; wanted a manifest object. Fix: rebuild the extension.',
        )
      }
      bytes = Buffer.from(
        stringifyWithFormatting(
          { ...manifest, version_name: '0'.repeat(64) },
          getDefaultFormatting(),
        ),
      )
    }
    chunks.push(
      Buffer.from(relative),
      Buffer.from([0]),
      bytes,
      Buffer.from([0]),
    )
  }
  return crypto.hash('sha256', Buffer.concat(chunks), 'hex')
}

async function fileDigest(target: string): Promise<string> {
  return crypto.hash('sha256', await readSecureBrowserBridgeFile(target), 'hex')
}

async function verifyBrowserBridgeDirectory(
  target: string,
): Promise<string | undefined> {
  const details = await lstat(target).catch(() => undefined)
  return details?.isDirectory() &&
    !details.isSymbolicLink() &&
    details.uid === process.getuid?.() &&
    (details.mode & 0o022) === 0
    ? undefined
    : `${target} is linked, shared, foreign, or not a directory`
}

async function verifyBrowserBridgeDigests(
  root: string,
  expected: Record<string, unknown>,
  files: readonly string[],
  prefix = '',
): Promise<string[]> {
  const errors: string[] = []
  for (const relative of files) {
    const target = path.join(root, relative)
    try {
      if ((await fileDigest(target)) !== expected[relative]) {
        errors.push(`${prefix}${relative} hash is incorrect`)
      }
    } catch (error) {
      errors.push(errorMessage(error))
    }
  }
  return errors
}

async function verifyBrowserBridgeExtensionFingerprint(
  root: string,
  expected: unknown,
): Promise<string[]> {
  try {
    const errors: string[] = []
    if ((await browserBridgePackagedFingerprint(root)) !== expected) {
      errors.push('browser bridge packaged fingerprint is incorrect')
    }
    const manifest: unknown = JSON.parse(
      (
        await readSecureBrowserBridgeFile(path.join(root, 'manifest.json'))
      ).toString('utf8'),
    )
    if (!isPlainObject(manifest) || manifest['version_name'] !== expected) {
      errors.push('browser bridge manifest fingerprint is incorrect')
    }
    const worker = browserWorkerManifestFilename(manifest)
    if (
      !worker ||
      browserExecutableArtifactFilename(
        'background',
        await readSecureBrowserBridgeFile(path.join(root, worker)),
      ) !== worker
    ) {
      errors.push(
        'browser bridge worker filename does not match its content digest',
      )
    }
    return errors
  } catch (error) {
    return [errorMessage(error)]
  }
}

async function verifyBrowserBridgeManifest(target: string): Promise<string[]> {
  try {
    const installation = browserBridgeInstallation()
    const manifestValue: unknown = JSON.parse(
      (await readSecureBrowserBridgeFile(target)).toString('utf8'),
    )
    const origin = `chrome-extension://${installation.extensionId}/`
    const manifestIsValid =
      isPlainObject(manifestValue) &&
      Object.keys(manifestValue).toSorted().join(',') ===
        'allowed_origins,description,name,path,type' &&
      typeof manifestValue['description'] === 'string' &&
      manifestValue['description'].trim().length > 0 &&
      manifestValue['name'] === installation.host &&
      manifestValue['path'] === installation.launcher &&
      manifestValue['type'] === 'stdio' &&
      Array.isArray(manifestValue['allowed_origins']) &&
      manifestValue['allowed_origins'].length === 1 &&
      manifestValue['allowed_origins'][0] === origin
    return manifestIsValid
      ? []
      : ['browser bridge native-host manifest is incorrect']
  } catch (error) {
    return [errorMessage(error)]
  }
}

async function verifyBrowserBridgeSignatures(app: string): Promise<string[]> {
  const errors: string[] = []
  for (const target of [
    app,
    path.join(app, 'Contents/MacOS/browser-bridge-host'),
    path.join(app, 'Contents/MacOS/browser-bridge-authorizer'),
    path.join(app, 'Contents/MacOS/node'),
  ]) {
    const result = await spawn(
      '/usr/bin/codesign',
      ['--verify', '--strict', '--verbose=2', target],
      { throws: false, timeout: 30_000 },
    )
    if (result.code !== 0) {
      errors.push(`${target} ad-hoc signature is invalid`)
    }
  }
  return errors
}

export async function verifyBrowserBridgeArtifact(config: {
  app: string
  extensionPath: string
  manifest?: string | undefined
  receipt: string
}): Promise<BrowserBridgeInstallResult> {
  const errors: string[] = []
  for (const directory of [
    path.dirname(config.app),
    config.app,
    path.join(config.app, 'Contents'),
    path.join(config.app, 'Contents/MacOS'),
    path.join(config.app, 'Contents/Resources'),
    config.extensionPath,
  ]) {
    const directoryError = await verifyBrowserBridgeDirectory(directory)
    if (directoryError) {
      errors.push(directoryError)
    }
  }
  let receiptValue: unknown
  try {
    receiptValue = JSON.parse(
      (await readSecureBrowserBridgeFile(config.receipt)).toString('utf8'),
    )
  } catch {
    return { errors: ['browser bridge receipt is unreadable'], valid: false }
  }
  errors.push(...validateBrowserBridgeInstallationReceipt(receiptValue))
  if (
    !isPlainObject(receiptValue) ||
    !isPlainObject(receiptValue['files']) ||
    !isPlainObject(receiptValue['extensionFiles'])
  ) {
    return { errors, valid: false }
  }
  let extensionFiles: string[] = []
  try {
    extensionFiles = await browserBridgeExtensionFiles(config.extensionPath)
  } catch (error) {
    errors.push(errorMessage(error))
  }
  if (
    extensionFiles.join(',') !==
    Object.keys(receiptValue['extensionFiles']).toSorted().join(',')
  ) {
    errors.push('extension file inventory is incorrect')
  }
  errors.push(
    ...(await verifyBrowserBridgeExtensionFingerprint(
      config.extensionPath,
      receiptValue['extensionFingerprint'],
    )),
  )
  errors.push(
    ...(await verifyBrowserBridgeDigests(
      config.app,
      receiptValue['files'],
      INSTALL_FILES,
    )),
    ...(await verifyBrowserBridgeDigests(
      config.extensionPath,
      receiptValue['extensionFiles'],
      extensionFiles,
      'extension/',
    )),
  )
  try {
    if (!browserBridgeNodeVersionIsValid(receiptValue['nodeVersion'])) {
      throw new Error('browser bridge receipt has no exact Node version')
    }
    await validateBrowserNodeRuntimeExecutable(
      path.join(config.app, 'Contents/MacOS/node'),
      { expectedVersion: receiptValue['nodeVersion'] },
    )
  } catch (error) {
    errors.push(
      `browser bridge Node runtime is invalid: ${errorMessage(error)}`,
    )
  }
  if (config.manifest) {
    errors.push(...(await verifyBrowserBridgeManifest(config.manifest)))
  }
  errors.push(...(await verifyBrowserBridgeSignatures(config.app)))
  return {
    errors,
    compatibility: browserBridgeCompatibilityIsSupported(
      receiptValue['compatibility'],
    )
      ? receiptValue['compatibility']
      : undefined,
    fingerprint:
      typeof receiptValue['extensionFingerprint'] === 'string'
        ? receiptValue['extensionFingerprint']
        : undefined,
    sourceFingerprint:
      typeof receiptValue['sourceFingerprint'] === 'string'
        ? receiptValue['sourceFingerprint']
        : undefined,
    valid: errors.length === 0,
  }
}

export async function verifyBrowserBridgeInstallation(): Promise<BrowserBridgeInstallResult> {
  const installation = browserBridgeInstallation()
  return await verifyBrowserBridgeArtifact({
    app: installation.app,
    extensionPath: installation.extensionPath,
    manifest: installation.manifest,
    receipt: installation.receipt,
  })
}

export {
  INSTALL_FILES as BROWSER_BRIDGE_INSTALL_FILES,
  REQUIRED_EXTENSION_FILES as BROWSER_BRIDGE_INSTALL_EXTENSION_FILES,
}
