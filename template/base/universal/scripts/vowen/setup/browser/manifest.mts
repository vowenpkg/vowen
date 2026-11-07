import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { browserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'
import { BROWSER_BRIDGE_LOCAL_MANIFESTS } from '../../paths/ai/browser/bridge/runtime.mts'

function browserBridgeLocalNativeManifest(): Record<string, unknown> {
  const installation = browserBridgeInstallation()
  return {
    __proto__: null,
    allowed_origins: [`chrome-extension://${installation.extensionId}/`],
    description: 'Keel Browser Bridge',
    name: installation.host,
    path: installation.launcher,
    type: 'stdio',
  }
}

export async function assertPrivateDirectory(target: string): Promise<void> {
  const details = await lstat(target)
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid?.() ||
    (details.mode & 0o022) !== 0
  ) {
    throw new Error(
      `Browser bridge install path is unsafe. Where: ${target}. Saw: a linked, shared, or foreign directory; wanted a current-user directory without shared writes. Fix: repair the directory and retry ai:drive:setup.`,
    )
  }
}

export interface BrowserBridgeManifestSnapshot {
  manifest: string
  bytes: Buffer | undefined
}

export async function readBrowserBridgeLocalManifest(): Promise<
  BrowserBridgeManifestSnapshot[]
> {
  const snapshots: BrowserBridgeManifestSnapshot[] = []
  for (const manifest of BROWSER_BRIDGE_LOCAL_MANIFESTS) {
    const current = await browserBridgePathStat(manifest)
    if (current?.isSymbolicLink()) {
      throw new Error(
        `Browser bridge manifest is unsafe. Where: ${manifest}. Saw: a symbolic link; wanted a current-user regular file. Fix: remove the link and retry ai:drive:setup.`,
      )
    }
    snapshots.push({
      manifest,
      bytes: current ? await readFile(manifest) : undefined,
    })
  }
  return snapshots
}

export async function browserBridgePathStat(target: string) {
  return await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
}

export async function writeBrowserBridgeLocalManifest(): Promise<void> {
  for (const manifest of BROWSER_BRIDGE_LOCAL_MANIFESTS) {
    await writeBrowserBridgeManifestAt(manifest)
  }
}

async function writeBrowserBridgeManifestAt(manifest: string): Promise<void> {
  const parent = path.dirname(manifest)
  await mkdir(parent, { mode: 0o700, recursive: true })
  await assertPrivateDirectory(parent)
  const temporary = `${manifest}.${process.pid}.tmp`
  const contents = `${JSON.stringify(browserBridgeLocalNativeManifest(), undefined, 2)}\n`
  await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
  const handle = await open(
    temporary,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  await handle.close()
  await rename(temporary, manifest)
  if ((await readFile(manifest, 'utf8')) !== contents)
    throw new Error('Browser native-host manifest verification failed.')
}

export async function restoreBrowserBridgeLocalManifest(
  previous: readonly BrowserBridgeManifestSnapshot[] | undefined,
): Promise<void> {
  for (const { manifest, bytes } of previous ?? []) {
    if (bytes === undefined) {
      await safeDelete(manifest)
      continue
    }
    const temporary = `${manifest}.${process.pid}.restore`
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temporary, manifest)
  }
}
