import crypto from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import {
  BROWSER_BRIDGE_EXTENSION_SOURCE_DIR,
  REPO_ROOT,
} from '../../../paths.mts'
import { BROWSER_MAINTENANCE_NATIVE_HOST } from '../../../ai/browser/bridge/maintenance/protocol.mts'
import { browserBridgeBundleInputFingerprint } from '../../../ai/browser/bridge/bundle-inputs.mts'
import { BROWSER_MAINTENANCE_RUNTIME_DIR } from '../../../paths/setup/browser/maintenance.mts'
import { buildBrowserBridgeRuntimeBundle } from '../runtime/bundle.mts'
import { macOsAppPaths } from '../../../paths/setup/macos-app.mts'
import {
  browserNodeRuntimeFingerprint,
  resolveBrowserNodeRuntime,
  stageBrowserNodeRuntime,
} from '../runtime/node.mts'
import { validateBrowserNodeRuntimeExecutable } from '../runtime/node-validation.mts'

export interface BrowserMaintenanceHostArtifact {
  app: string
  launcher: string
  node: string
  host: string
  receipt: string
}

const MAINTENANCE_HELPER_SOURCES = [
  'launcher.cc',
  'launcher-lifecycle.cc',
  'launcher-lifecycle.h',
  'launcher-policy.cc',
  'launcher-policy.h',
  'process-attestation.cc',
  'process-attestation.h',
]

export async function browserMaintenanceSourceFingerprint(): Promise<string> {
  const bridgeRoot = path.dirname(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR)
  const bundleFingerprint = await browserBridgeBundleInputFingerprint(
    [path.join(bridgeRoot, 'maintenance', 'entry.mts')],
    REPO_ROOT,
    [path.join(REPO_ROOT, 'node_modules/rolldown/package.json')],
  )
  const helperRoot = path.join(bridgeRoot, 'native-helper')
  const helperInputs = await Promise.all(
    MAINTENANCE_HELPER_SOURCES.map(
      async name =>
        `${name}\0${(await readFile(path.join(helperRoot, name))).toString('base64')}`,
    ),
  )
  const compiler = await spawn('/usr/bin/clang++', ['--version'], {
    stdioString: true,
    timeout: 10_000,
  })
  const nodeRuntime = await resolveBrowserNodeRuntime()
  const artifactSource = await readFile(import.meta.filename)
  const setupSource = await readFile(
    path.join(path.dirname(import.meta.filename), 'host.mts'),
  )
  return crypto.hash(
    'sha256',
    [
      bundleFingerprint,
      ...helperInputs,
      compiler.stdout,
      browserNodeRuntimeFingerprint(nodeRuntime),
      artifactSource,
      setupSource,
    ].join('\0'),
    'hex',
  )
}

export function browserMaintenanceArtifactPaths(
  outputDirectory: string,
): BrowserMaintenanceHostArtifact {
  const app = path.join(outputDirectory, 'Keel Browser Maintenance.app')
  const { macOS, resources } = macOsAppPaths(app)
  return {
    app,
    launcher: path.join(macOS, 'browser-bridge-host'),
    node: path.join(macOS, 'node'),
    host: path.join(resources, 'native-host.generated.mjs'),
    receipt: path.join(outputDirectory, 'maintenance-build.json'),
  }
}

async function validReceipt(
  receiptPath: string,
  fingerprint: string,
): Promise<
  { files: Record<string, unknown>; nodeVersion: string } | undefined
> {
  const info = await lstat(receiptPath)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  ) {
    return undefined
  }
  const receipt: unknown = JSON.parse(await readFile(receiptPath, 'utf8'))
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    !('version' in receipt) ||
    receipt.version !== 1 ||
    !('fingerprint' in receipt) ||
    receipt.fingerprint !== fingerprint ||
    !('nodeVersion' in receipt) ||
    typeof receipt.nodeVersion !== 'string' ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(receipt.nodeVersion) ||
    !('files' in receipt) ||
    !receipt.files ||
    typeof receipt.files !== 'object'
  ) {
    return undefined
  }
  return {
    files: receipt.files as Record<string, unknown>,
    nodeVersion: receipt.nodeVersion,
  }
}

export async function verifyBrowserMaintenanceHostArtifact(
  outputDirectory: string,
  options: { expectedFingerprint?: string | undefined } = {},
): Promise<{
  valid: boolean
  fingerprint?: string | undefined
  errors: string[]
}> {
  const fingerprint =
    options.expectedFingerprint ?? (await browserMaintenanceSourceFingerprint())
  const paths = browserMaintenanceArtifactPaths(outputDirectory)
  try {
    const receipt = await validReceipt(paths.receipt, fingerprint)
    if (!receipt) {
      return {
        valid: false,
        errors: ['maintenance receipt is unsafe or stale'],
      }
    }
    const { files, nodeVersion } = receipt
    const targets = {
      launcher: paths.launcher,
      node: paths.node,
      host: paths.host,
      info: macOsAppPaths(paths.app).info,
    }
    for (const [label, target] of Object.entries(targets)) {
      const info = await lstat(target)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.uid !== process.getuid?.() ||
        (info.mode & 0o022) !== 0
      ) {
        return { valid: false, errors: [`unsafe ${label} artifact`] }
      }
      if (
        files[label] !== crypto.hash('sha256', await readFile(target), 'hex')
      ) {
        return { valid: false, errors: ['maintenance artifact hash mismatch'] }
      }
    }
    await validateBrowserNodeRuntimeExecutable(paths.node, {
      expectedVersion: nodeVersion,
    })
    const signature = await spawn(
      '/usr/bin/codesign',
      ['--verify', '--deep', '--strict', paths.app],
      { throws: false, timeout: 30_000 },
    )
    if (signature.code !== 0) {
      return {
        valid: false,
        errors: ['maintenance application signature is invalid'],
      }
    }
    return { valid: true, fingerprint, errors: [] }
  } catch {
    return {
      valid: false,
      errors: ['maintenance artifact receipt or files are unavailable'],
    }
  }
}

export async function buildBrowserMaintenanceHostArtifact(
  outputDirectory: string,
  installedLauncherPath: string,
  options: { sourceFingerprint?: string | undefined } = {},
): Promise<BrowserMaintenanceHostArtifact> {
  const fingerprint =
    options.sourceFingerprint ?? (await browserMaintenanceSourceFingerprint())
  const nodeRuntime = await resolveBrowserNodeRuntime()
  const { app, launcher, node, host, receipt } =
    browserMaintenanceArtifactPaths(outputDirectory)
  const macOS = path.dirname(launcher)
  const resources = path.dirname(host)
  await mkdir(macOS, { mode: 0o700, recursive: true })
  await mkdir(resources, { mode: 0o700, recursive: true })
  await stageBrowserNodeRuntime(nodeRuntime, node)
  const bridgeRoot = path.dirname(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR)
  await buildBrowserBridgeRuntimeBundle(
    path.join(bridgeRoot, 'maintenance', 'entry.mts'),
    host,
  )
  const helperRoot = path.join(bridgeRoot, 'native-helper')
  await spawn(
    '/usr/bin/clang++',
    [
      '-std=c++20',
      '-O2',
      `-DKEEL_BROWSER_INSTALLED_LAUNCHER=${JSON.stringify(installedLauncherPath)}`,
      `-DKEEL_BROWSER_LAST_FAILURE_PATH=${JSON.stringify(path.join(BROWSER_MAINTENANCE_RUNTIME_DIR, 'last-failure.json'))}`,
      '-DKEEL_BROWSER_LOCAL_BROKER_IDENTIFIER="dev.vowen.vowen.browser_maintenance"',
      path.join(helperRoot, 'launcher.cc'),
      path.join(helperRoot, 'launcher-lifecycle.cc'),
      path.join(helperRoot, 'launcher-policy.cc'),
      path.join(helperRoot, 'process-attestation.cc'),
      '-framework',
      'CoreFoundation',
      '-framework',
      'Security',
      '-o',
      launcher,
    ],
    { timeout: 120_000 },
  )
  for (const target of [node, launcher]) {
    await spawn(
      '/usr/bin/codesign',
      [
        '--sign',
        '-',
        '--force',
        '--identifier',
        BROWSER_MAINTENANCE_NATIVE_HOST,
        target,
      ],
      { timeout: 30_000 },
    )
  }
  await validateBrowserNodeRuntimeExecutable(node, {
    expectedVersion: nodeRuntime.version,
  })
  const { info } = macOsAppPaths(app)
  await writeFile(
    info,
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>browser-bridge-host</string><key>CFBundleIdentifier</key><string>${BROWSER_MAINTENANCE_NATIVE_HOST}</string><key>CFBundleName</key><string>Keel Browser Maintenance</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>LSBackgroundOnly</key><true/></dict></plist>\n`,
    { mode: 0o600 },
  )
  await spawn(
    '/usr/bin/codesign',
    [
      '--sign',
      '-',
      '--force',
      '--identifier',
      BROWSER_MAINTENANCE_NATIVE_HOST,
      app,
    ],
    { timeout: 30_000 },
  )
  const hashes: Record<string, string> = {}
  for (const [label, target] of Object.entries({
    launcher,
    node,
    host,
    info,
  })) {
    hashes[label] = crypto.hash('sha256', await readFile(target), 'hex')
  }
  await writeFile(
    receipt,
    `${JSON.stringify({
      files: hashes,
      fingerprint,
      nodeVersion: nodeRuntime.version,
      version: 1,
    })}\n`,
    { mode: 0o600 },
  )
  return { app, launcher, node, host, receipt }
}
