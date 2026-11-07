import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import {
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_APP,
  BROWSER_BRIDGE_LOCAL_EXTENSION,
  BROWSER_BRIDGE_LOCAL_RECEIPT,
} from '../../paths/ai/browser/bridge/runtime.mts'
import {
  BROWSER_BRIDGE_PENDING_ACTIVE,
  BROWSER_BRIDGE_PENDING_ROOT,
  BROWSER_BRIDGE_PENDING_UPDATE,
} from '../../paths/setup/browser/update.mts'
import { verifyBrowserBridgeArtifact } from '../../ai/browser/bridge/installation.mts'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export interface BrowserBridgePendingUpdate {
  version: 1
  sourceFingerprint: string
  targetFingerprint: string
  targetReceiptDigest: string
  priorReceiptDigest?: string | undefined
  phase:
    | 'queued'
    | 'bootstrap'
    | 'commit-intent'
    | 'activating'
    | 'awaiting-worker'
    | 'blocked'
  bootstrapSourceFingerprint?: string | undefined
  lease?:
    | {
        leaseId: string
        ownerNonce: string
        workerGeneration: string
        browserId: string
      }
    | undefined
  nextAttemptAt: number
  lastFailureCode?: string | undefined
}

function isHexDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{64}$/u.test(value)
}

async function assertNoSymlinkAncestors(target: string): Promise<void> {
  const parsed = path.parse(target)
  let current = parsed.root
  const segments = path
    .relative(parsed.root, target)
    .split(path.sep)
    .filter(Boolean)
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    current = path.join(current, segment)
    const details = await lstat(current).catch(
      (error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? undefined : Promise.reject(error),
    )
    if (details?.isSymbolicLink()) {
      throw new Error(
        `Pending browser update path contains a symbolic link: ${current}`,
      )
    }
  }
}

const uuidPattern =
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u

function validatePendingIdentity(value: Record<string, unknown>): void {
  if (value['version'] !== 1) {
    throw new TypeError(
      'Pending browser update has an unsupported descriptor version.',
    )
  }
  const digests = [
    value['sourceFingerprint'],
    value['targetFingerprint'],
    value['targetReceiptDigest'],
  ]
  if (!digests.every(isHexDigest)) {
    throw new TypeError(
      'Pending browser update has an invalid fingerprint or receipt digest.',
    )
  }
  if (
    value['priorReceiptDigest'] !== undefined &&
    !isHexDigest(value['priorReceiptDigest'])
  ) {
    throw new TypeError(
      'Pending browser update has an invalid prior receipt digest.',
    )
  }
}

function validatePendingPhase(value: Record<string, unknown>): void {
  const phases = [
    'queued',
    'bootstrap',
    'commit-intent',
    'activating',
    'awaiting-worker',
    'blocked',
  ]
  if (!phases.includes(String(value['phase']))) {
    throw new TypeError('Pending browser update has an invalid phase.')
  }
  if (
    value['bootstrapSourceFingerprint'] !== undefined &&
    !isHexDigest(value['bootstrapSourceFingerprint'])
  ) {
    throw new TypeError('Pending browser update bootstrap identity is invalid.')
  }
  if (
    value['phase'] === 'bootstrap' &&
    (!isHexDigest(value['bootstrapSourceFingerprint']) ||
      value['lease'] !== undefined)
  ) {
    throw new TypeError(
      'Pending browser bootstrap requires a source identity and no lease.',
    )
  }
  if (
    ['commit-intent', 'activating', 'awaiting-worker'].includes(
      String(value['phase']),
    ) &&
    value['lease'] === undefined
  ) {
    throw new TypeError(
      'Pending browser update phase requires a maintenance lease.',
    )
  }
}

function validatePendingSchedule(value: Record<string, unknown>): void {
  if (
    !Number.isSafeInteger(value['nextAttemptAt']) ||
    Number(value['nextAttemptAt']) < 0
  ) {
    throw new TypeError('Pending browser update has an invalid retry time.')
  }
  if (
    value['lastFailureCode'] !== undefined &&
    (typeof value['lastFailureCode'] !== 'string' ||
      !/^[A-Z\d_]{1,96}$/u.test(value['lastFailureCode']))
  ) {
    throw new TypeError('Pending browser update has an invalid failure code.')
  }
}

function validatePendingLease(value: Record<string, unknown>): void {
  if (value['lease'] === undefined) {
    return
  }
  if (!isPlainObject(value['lease'])) {
    throw new TypeError(
      'Pending browser update has an invalid maintenance lease.',
    )
  }
  const lease = value['lease']
  const fields = ['leaseId', 'ownerNonce', 'workerGeneration', 'browserId']
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!
    if (typeof lease[field] !== 'string' || !uuidPattern.test(lease[field])) {
      throw new TypeError(
        'Pending browser update has an invalid maintenance lease.',
      )
    }
  }
  if (
    Object.keys(lease).toSorted().join(',') !==
    'browserId,leaseId,ownerNonce,workerGeneration'
  ) {
    throw new TypeError('Pending browser update lease has unknown fields.')
  }
}

function validatePendingKeys(value: Record<string, unknown>): void {
  const allowed = new Set([
    'bootstrapSourceFingerprint',
    'lastFailureCode',
    'lease',
    'nextAttemptAt',
    'phase',
    'priorReceiptDigest',
    'sourceFingerprint',
    'targetFingerprint',
    'targetReceiptDigest',
    'version',
  ])
  const keys = Object.keys(value)
  for (let index = 0; index < keys.length; index += 1) {
    if (!allowed.has(keys[index]!)) {
      throw new TypeError(
        'Pending browser update has unknown descriptor fields.',
      )
    }
  }
}

export function validateBrowserBridgePendingUpdate(
  value: unknown,
): asserts value is BrowserBridgePendingUpdate {
  if (!isPlainObject(value)) {
    throw new TypeError(
      'Pending browser update has an unsupported descriptor version.',
    )
  }
  validatePendingIdentity(value)
  validatePendingPhase(value)
  validatePendingSchedule(value)
  validatePendingLease(value)
  validatePendingKeys(value)
}

async function assertPrivateDirectory(
  target: string,
  options: { create?: boolean | undefined } = {},
): Promise<void> {
  if (options.create) {
    await mkdir(target, { recursive: true, mode: 0o700 })
  }
  const details = await lstat(target)
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid?.() ||
    (details.mode & 0o077) !== 0
  ) {
    throw new Error(
      'Pending browser update path is not a private current-user directory.',
    )
  }
}

async function readOptionalPending(): Promise<Buffer | undefined> {
  const stat = await lstat(BROWSER_BRIDGE_PENDING_UPDATE).catch(
    (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  if (!stat) {
    return undefined
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  ) {
    throw new Error(
      'Pending browser update descriptor is not a private current-user file.',
    )
  }
  const handle = await open(
    BROWSER_BRIDGE_PENDING_UPDATE,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  try {
    const actual = await handle.stat()
    if (
      !actual.isFile() ||
      actual.uid !== process.getuid?.() ||
      (actual.mode & 0o077) !== 0
    ) {
      throw new Error(
        'Pending browser update descriptor changed while opening.',
      )
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function readBrowserBridgePendingUpdate(): Promise<
  BrowserBridgePendingUpdate | undefined
> {
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_PENDING_ROOT)
  await assertPrivateDirectory(BROWSER_BRIDGE_PENDING_ROOT).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    },
  )
  const bytes = await readOptionalPending()
  if (!bytes) {
    return undefined
  }
  const value: unknown = JSON.parse(bytes.toString('utf8'))
  validateBrowserBridgePendingUpdate(value)
  return value
}

export async function writeBrowserBridgePendingUpdate(
  record: BrowserBridgePendingUpdate | undefined,
): Promise<void> {
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_PENDING_ROOT)
  await mkdir(path.dirname(BROWSER_BRIDGE_PENDING_ROOT), {
    recursive: true,
    mode: 0o700,
  })
  await assertPrivateDirectory(path.dirname(BROWSER_BRIDGE_PENDING_ROOT))
  await assertPrivateDirectory(BROWSER_BRIDGE_PENDING_ROOT, { create: true })
  if (record === undefined) {
    await safeDelete(BROWSER_BRIDGE_PENDING_UPDATE).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      },
    )
    const directory = await open(
      BROWSER_BRIDGE_PENDING_ROOT,
      constants.O_RDONLY,
    )
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
    return
  }
  validateBrowserBridgePendingUpdate(record)
  const temporary = path.join(
    BROWSER_BRIDGE_PENDING_ROOT,
    `.update-${process.pid}-${crypto.randomUUID()}.tmp`,
  )
  const handle = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  )
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, BROWSER_BRIDGE_PENDING_UPDATE)
  const directory = await open(BROWSER_BRIDGE_PENDING_ROOT, constants.O_RDONLY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

export async function browserBridgeArtifactReceiptDigest(
  activeRoot: string,
): Promise<string | undefined> {
  const receipt = path.join(
    activeRoot,
    path.relative(BROWSER_BRIDGE_LOCAL_ACTIVE, BROWSER_BRIDGE_LOCAL_RECEIPT),
  )
  await assertNoSymlinkAncestors(receipt)
  const stat = await lstat(receipt).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  if (!stat) {
    return undefined
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  ) {
    throw new Error(
      'Browser bridge receipt is not a private current-user file.',
    )
  }
  const handle = await open(receipt, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const actual = await handle.stat()
    if (
      !actual.isFile() ||
      actual.uid !== process.getuid?.() ||
      (actual.mode & 0o077) !== 0
    ) {
      throw new Error('Browser bridge receipt changed while opening.')
    }
    return crypto.hash('sha256', await handle.readFile(), 'hex')
  } finally {
    await handle.close()
  }
}

export async function verifyBrowserBridgeUpdateArtifact(
  activeRoot: string,
  expectedReceiptDigest: string,
): Promise<void> {
  if (!isHexDigest(expectedReceiptDigest)) {
    throw new TypeError('Expected browser bridge receipt digest is invalid.')
  }
  const receiptDigest = await browserBridgeArtifactReceiptDigest(activeRoot)
  if (receiptDigest !== expectedReceiptDigest) {
    throw new Error(
      'Browser bridge artifact receipt digest does not match the pending update.',
    )
  }
  const result = await verifyBrowserBridgeArtifact({
    app: path.join(
      activeRoot,
      path.relative(BROWSER_BRIDGE_LOCAL_ACTIVE, BROWSER_BRIDGE_LOCAL_APP),
    ),
    extensionPath: path.join(
      activeRoot,
      path.relative(
        BROWSER_BRIDGE_LOCAL_ACTIVE,
        BROWSER_BRIDGE_LOCAL_EXTENSION,
      ),
    ),
    receipt: path.join(
      activeRoot,
      path.relative(BROWSER_BRIDGE_LOCAL_ACTIVE, BROWSER_BRIDGE_LOCAL_RECEIPT),
    ),
  })
  if (!result.valid) {
    throw new Error(
      `Browser bridge artifact failed verification: ${result.errors.join('; ')}`,
    )
  }
}

export async function verifyBrowserBridgePendingArtifact(
  record: BrowserBridgePendingUpdate,
): Promise<void> {
  validateBrowserBridgePendingUpdate(record)
  await assertPrivateDirectory(BROWSER_BRIDGE_PENDING_ROOT)
  await assertPrivateDirectory(BROWSER_BRIDGE_PENDING_ACTIVE)
  await verifyBrowserBridgeUpdateArtifact(
    BROWSER_BRIDGE_PENDING_ACTIVE,
    record.targetReceiptDigest,
  )
}
