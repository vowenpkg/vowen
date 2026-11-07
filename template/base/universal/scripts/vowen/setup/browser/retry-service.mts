import crypto from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE,
  BROWSER_BRIDGE_RETRY_SERVICE_ENTRY,
  BROWSER_BRIDGE_RETRY_SERVICE_LOG,
  BROWSER_BRIDGE_RETRY_SERVICE_PLIST,
  BROWSER_BRIDGE_RETRY_SERVICE_ROOT,
} from '../../paths/setup/browser/update.mts'
import { buildBrowserBridgeRuntimeBundle } from './runtime/bundle.mts'
import { REPO_ROOT } from '../../paths.mts'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import {
  browserNodeRuntimeFingerprint,
  resolveBrowserNodeRuntime,
} from './runtime/node.mts'
import { validateBrowserNodeRuntimeExecutable } from './runtime/node-validation.mts'

export const browserBridgeRetryServiceLabel =
  'dev.vowen.vowen.browser_bridge.retry'

const retryBundleEntry = fileURLToPath(
  new URL('./retry-entry.mts', import.meta.url),
)
const retryBundleReceipt = path.join(
  BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE,
  'retry-build.json',
)

async function retryBundleIdentity(bundle: Buffer): Promise<string> {
  const nodeRuntime = await resolveBrowserNodeRuntime()
  const inputs = [
    import.meta.filename,
    fileURLToPath(new URL('./runtime/bundle.mts', import.meta.url)),
    retryBundleEntry,
    fileURLToPath(new URL('./retry.mts', import.meta.url)),
    fileURLToPath(new URL('./runtime/node.mts', import.meta.url)),
    fileURLToPath(new URL('./runtime/node-validation.mts', import.meta.url)),
    path.join(REPO_ROOT, 'node_modules/rolldown/package.json'),
    path.join(REPO_ROOT, 'pnpm-lock.yaml'),
  ]
  const chunks: Buffer[] = [
    Buffer.from(browserNodeRuntimeFingerprint(nodeRuntime)),
    Buffer.from([0]),
  ]
  for (let index = 0, { length } = inputs; index < length; index += 1) {
    chunks.push(await readFile(inputs[index]!), Buffer.from([0]))
  }
  return `${JSON.stringify({
    version: 1,
    builder: crypto.hash('sha256', Buffer.concat(chunks)),
    bundle: crypto.hash('sha256', bundle),
  })}\n`
}

function xml(value: string): string {
  return value.replace(
    /[<>&"']/gu,
    character =>
      ({
        '<': '&lt;',
        '>': '&gt;',
        '&': '&amp;',
        '"': '&quot;',
        "'": '&apos;',
      })[character]!,
  )
}

export function browserBridgeRetryServicePlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${browserBridgeRetryServiceLabel}</string>\n<key>ProgramArguments</key><array><string>${xml(path.join(BROWSER_BRIDGE_RETRY_SERVICE_ROOT, 'active', 'node'))}</string><string>${xml(BROWSER_BRIDGE_RETRY_SERVICE_ENTRY)}</string><string>--once</string></array>\n<key>RunAtLoad</key><true/>\n<key>StartInterval</key><integer>60</integer>\n<key>StandardOutPath</key><string>${xml(BROWSER_BRIDGE_RETRY_SERVICE_LOG)}</string>\n<key>StandardErrorPath</key><string>${xml(BROWSER_BRIDGE_RETRY_SERVICE_LOG)}</string>\n</dict></plist>\n`
}

async function assertPrivateDirectory(
  directory: string,
  options: { create?: boolean | undefined } = {},
): Promise<void> {
  if (options.create) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
  }
  const details = await lstat(directory)
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid?.() ||
    (details.mode & 0o077) !== 0
  ) {
    throw new Error(`Browser retry service path is unsafe: ${directory}`)
  }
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
        `Browser retry service path contains a symbolic link: ${current}`,
      )
    }
  }
}

async function replaceFile(
  target: string,
  contents: Buffer | string,
): Promise<void> {
  const temporary = `${target}.${process.pid}-${crypto.randomUUID()}.tmp`
  const handle = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  )
  try {
    await handle.writeFile(contents)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, target)
  const directory = await open(path.dirname(target), constants.O_RDONLY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function readPrivateFile(target: string): Promise<Buffer | undefined> {
  const stat = await lstat(target).catch((error: NodeJS.ErrnoException) =>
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
    throw new Error(`Browser retry service file is not private: ${target}`)
  }
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const actual = await handle.stat()
    if (
      !actual.isFile() ||
      actual.uid !== process.getuid?.() ||
      (actual.mode & 0o077) !== 0
    ) {
      throw new Error(
        `Browser retry service file changed while opening: ${target}`,
      )
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function installBundle(entry: string, output: string): Promise<void> {
  const staging = await mkdtemp(
    path.join(BROWSER_BRIDGE_RETRY_SERVICE_ROOT, '.bundle-'),
  )
  try {
    const staged = path.join(staging, path.basename(output))
    await buildBrowserBridgeRuntimeBundle(entry, staged)
    const bytes = await readFile(staged)
    const identity = await retryBundleIdentity(bytes)
    const current = await readPrivateFile(output)
    if (
      !current ||
      crypto.hash('sha256', bytes) !== crypto.hash('sha256', current)
    ) {
      await replaceFile(output, bytes)
    }
    const stagedStat = await lstat(staged)
    if (stagedStat.isSymbolicLink() || stagedStat.uid !== process.getuid?.()) {
      throw new Error('Staged browser retry service bundle is unsafe.')
    }
    const currentReceipt = await readPrivateFile(retryBundleReceipt)
    if (!currentReceipt?.equals(Buffer.from(identity))) {
      await replaceFile(retryBundleReceipt, identity)
    }
  } finally {
    await safeDelete(staging)
  }
}

export async function installBrowserBridgeRetryService(): Promise<void> {
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_RETRY_SERVICE_ROOT)
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_RETRY_SERVICE_PLIST)
  await assertPrivateDirectory(path.dirname(BROWSER_BRIDGE_RETRY_SERVICE_ROOT))
  await assertPrivateDirectory(BROWSER_BRIDGE_RETRY_SERVICE_ROOT, {
    create: true,
  })
  await assertPrivateDirectory(BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE, {
    create: true,
  })
  await installRetryNodeRuntime()
  await installBundle(retryBundleEntry, BROWSER_BRIDGE_RETRY_SERVICE_ENTRY)
  const plistChanged = await updateRetryServicePlist()
  await ensureRetryServiceLog()
  await bootstrapRetryService(plistChanged)
}

export async function ensureBrowserBridgeRetryService(): Promise<void> {
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_RETRY_SERVICE_ROOT)
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_RETRY_SERVICE_PLIST)
  const expectedPlist = Buffer.from(browserBridgeRetryServicePlist())
  const runtimeReady = await retryNodeRuntimeIsReady()
  const bundle = await readPrivateFile(BROWSER_BRIDGE_RETRY_SERVICE_ENTRY)
  const receipt = await readPrivateFile(retryBundleReceipt)
  const bundleReady =
    bundle && receipt?.equals(Buffer.from(await retryBundleIdentity(bundle)))
  const plist = await readPrivateFile(BROWSER_BRIDGE_RETRY_SERVICE_PLIST)
  const log = await readPrivateFile(BROWSER_BRIDGE_RETRY_SERVICE_LOG)
  if (
    !runtimeReady ||
    !bundle ||
    bundle.length === 0 ||
    !bundleReady ||
    !plist?.equals(expectedPlist) ||
    log === undefined
  ) {
    await installBrowserBridgeRetryService()
    return
  }
  await assertNoSymlinkAncestors(BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE)
  await assertPrivateDirectory(path.dirname(BROWSER_BRIDGE_RETRY_SERVICE_ROOT))
  await assertPrivateDirectory(BROWSER_BRIDGE_RETRY_SERVICE_ROOT)
  await assertPrivateDirectory(BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE)
  await installBundle(retryBundleEntry, BROWSER_BRIDGE_RETRY_SERVICE_ENTRY)
  await bootstrapRetryService(false)
}

async function retryNodeRuntimeIsReady(): Promise<boolean> {
  const nodePath = path.join(BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE, 'node')
  try {
    const nodeRuntime = await resolveBrowserNodeRuntime()
    await validateBrowserNodeRuntimeExecutable(nodePath, {
      expectedVersion: nodeRuntime.version,
      expectedSha256: nodeRuntime.sha256,
    })
  } catch {
    return false
  }
  return true
}

async function installRetryNodeRuntime(): Promise<void> {
  const nodeRuntime = await resolveBrowserNodeRuntime()
  const nodeTarget = path.join(BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE, 'node')
  try {
    await validateBrowserNodeRuntimeExecutable(nodeTarget, {
      expectedVersion: nodeRuntime.version,
      expectedSha256: nodeRuntime.sha256,
    })
  } catch {
    const temporary = `${nodeTarget}.${process.pid}-${crypto.randomUUID()}.tmp`
    await copyFile(nodeRuntime.path, temporary, constants.COPYFILE_EXCL)
    await chmod(temporary, 0o700)
    await validateBrowserNodeRuntimeExecutable(temporary, {
      expectedVersion: nodeRuntime.version,
      expectedSha256: nodeRuntime.sha256,
    })
    await rename(temporary, nodeTarget)
    const directory = await open(
      BROWSER_BRIDGE_RETRY_SERVICE_ACTIVE,
      constants.O_RDONLY,
    )
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  }
}

async function updateRetryServicePlist(): Promise<boolean> {
  await mkdir(path.dirname(BROWSER_BRIDGE_RETRY_SERVICE_PLIST), {
    recursive: true,
    mode: 0o700,
  })
  await assertPrivateDirectory(path.dirname(BROWSER_BRIDGE_RETRY_SERVICE_PLIST))
  const plistContents = browserBridgeRetryServicePlist()
  const oldPlist = await readPrivateFile(BROWSER_BRIDGE_RETRY_SERVICE_PLIST)
  const plistChanged = !oldPlist || !oldPlist.equals(Buffer.from(plistContents))
  if (plistChanged) {
    await replaceFile(BROWSER_BRIDGE_RETRY_SERVICE_PLIST, plistContents)
  }
  return plistChanged
}

async function ensureRetryServiceLog(): Promise<void> {
  const log = await lstat(BROWSER_BRIDGE_RETRY_SERVICE_LOG).catch(
    (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  if (!log) {
    await writeFile(BROWSER_BRIDGE_RETRY_SERVICE_LOG, '', {
      flag: 'wx',
      mode: 0o600,
    })
  } else if (
    !log.isFile() ||
    log.isSymbolicLink() ||
    log.uid !== process.getuid?.() ||
    (log.mode & 0o077) !== 0
  ) {
    throw new Error(
      'Browser retry service log is not a private current-user file.',
    )
  }
}

async function bootstrapRetryService(plistChanged: boolean): Promise<void> {
  const domain = `gui/${process.getuid?.()}`
  const loaded = await spawn(
    '/bin/launchctl',
    ['print', `${domain}/${browserBridgeRetryServiceLabel}`],
    { stdioString: true, throws: false, timeout: 10_000 },
  )
  if (plistChanged && loaded.code === 0) {
    await spawn(
      '/bin/launchctl',
      ['bootout', `${domain}/${browserBridgeRetryServiceLabel}`],
      { stdioString: true, timeout: 10_000 },
    )
  }
  if (loaded.code !== 0 || plistChanged) {
    await spawn(
      '/bin/launchctl',
      ['bootstrap', domain, BROWSER_BRIDGE_RETRY_SERVICE_PLIST],
      { stdioString: true, timeout: 10_000 },
    )
  }
}
