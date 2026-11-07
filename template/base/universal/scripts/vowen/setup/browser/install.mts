import crypto from 'node:crypto'
import { BROWSER_BRIDGE_COMPATIBILITY } from '../../ai/browser/bridge/compatibility.mts'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { macOsAppPaths } from '../../paths/setup/macos-app.mts'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  BROWSER_BRIDGE_EXTENSION_SOURCE_DIR,
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_ROOT,
  REPO_ROOT,
} from '../../paths.mts'
import { BROWSER_BRIDGE_LAST_FAILURE } from '../../paths/chrome.mts'
import { BROWSER_BRIDGE_LOCAL_MANIFESTS } from '../../paths/ai/browser/bridge/runtime.mts'
import {
  BROWSER_BRIDGE_INSTALL_FILES,
  browserBridgeExtensionFiles,
  verifyBrowserBridgeArtifact,
  verifyBrowserBridgeInstallation,
} from '../../ai/browser/bridge/installation.mts'
import {
  browserBridgeSourceFingerprint,
  stageBrowserBridgeExtension,
} from '../../ai/browser/bridge/extension/build.mts'
import { browserBridgeBundleInputFingerprint } from '../../ai/browser/bridge/bundle-inputs.mts'
import {
  clearBrowserBridgeLastFailure,
  readBrowserBridgeLastFailure,
} from '../../ai/browser/bridge/diagnostics.mts'
import { browserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'
import { prepareBrowserBridgeRuntime } from '../../ai/browser/bridge/runtime.mts'
import { activateBrowserBridgeArtifact } from './activate.mts'
import {
  assertPrivateDirectory,
  browserBridgePathStat,
  readBrowserBridgeLocalManifest,
  restoreBrowserBridgeLocalManifest,
  writeBrowserBridgeLocalManifest,
} from './manifest.mts'
import { assertNoActiveBrowserBridgeTasks } from './activity.mts'
import { assertBrowserBridgeIdle } from './idle.mts'
import { withBrowserBridgeSetupLock } from './lock.mts'
import { buildBrowserBridgeRuntimeBundle } from './runtime/bundle.mts'
import {
  ensureBrowserMaintenanceHost,
  installBrowserMaintenanceHost,
} from './maintenance/host.mts'
import {
  ensureBrowserBridgeRetryService,
  installBrowserBridgeRetryService,
} from './retry-service.mts'
import { readBrowserBridgePendingUpdate } from './pending.mts'
import type { BrowserBridgePendingUpdate } from './pending.mts'
import {
  queueBrowserBridgeArtifact,
  reusableBrowserBridgePendingUpdate,
} from './queue.mts'
import { retryBrowserBridgePendingUpdate } from './retry.mts'
import {
  browserNodeRuntimeFingerprint,
  resolveBrowserNodeRuntime,
  stageBrowserNodeRuntime,
  validateBrowserNodeRuntimeExecutable,
} from './runtime/node.mts'

interface BrowserBridgeSetupResult {
  extensionId: string
  extensionPath: string
  fingerprint: string
  nativeHostManifests: string[]
  status?: 'installed' | 'deferred' | undefined
}

function browserBridgeLocalInfoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>browser-bridge-host</string>
<key>CFBundleIdentifier</key><string>dev.vowen.vowen.browser_bridge</string>
<key>CFBundleName</key><string>Keel Browser Bridge</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>
`
}

function browserBridgeLocalCompileCommands(app: string) {
  const installation = browserBridgeInstallation()
  const sourceRoot = path.join(
    BROWSER_BRIDGE_EXTENSION_SOURCE_DIR,
    '..',
    'native-helper',
  )
  const { macOS } = macOsAppPaths(app)
  const configuration = [
    `-DKEEL_BROWSER_INSTALLED_LAUNCHER="${installation.launcher}"`,
    `-DKEEL_BROWSER_LAST_FAILURE_PATH=${JSON.stringify(BROWSER_BRIDGE_LAST_FAILURE)}`,
  ]
  return [
    {
      args: [
        '-std=c++20',
        '-O2',
        ...configuration,
        path.join(sourceRoot, 'launcher.cc'),
        path.join(sourceRoot, 'launcher-lifecycle.cc'),
        path.join(sourceRoot, 'launcher-policy.cc'),
        path.join(sourceRoot, 'process-attestation.cc'),
        '-framework',
        'CoreFoundation',
        '-framework',
        'Security',
        '-o',
        path.join(macOS, 'browser-bridge-host'),
      ],
      command: '/usr/bin/clang++',
    },
    {
      args: [
        '-std=c++20',
        '-O2',
        '-fobjc-arc',
        ...configuration,
        path.join(sourceRoot, 'authorize.mm'),
        path.join(sourceRoot, 'authorization-policy.cc'),
        path.join(sourceRoot, 'launcher-policy.cc'),
        path.join(sourceRoot, 'process-attestation.cc'),
        '-framework',
        'CoreFoundation',
        '-framework',
        'Foundation',
        '-framework',
        'LocalAuthentication',
        '-framework',
        'Security',
        '-o',
        path.join(macOS, 'browser-bridge-authorizer'),
      ],
      command: '/usr/bin/clang++',
    },
  ]
}

export async function bundleBrowserBridgeLocalHost(
  output: string,
): Promise<void> {
  const input = path.join(
    BROWSER_BRIDGE_EXTENSION_SOURCE_DIR,
    '..',
    'native',
    'entry.mts',
  )
  await buildBrowserBridgeRuntimeBundle(input, output)
  await smokeBrowserBridgeLocalHost(output)
}

async function smokeBrowserBridgeLocalHost(output: string): Promise<void> {
  const smokeFailurePath = path.join(
    path.dirname(output),
    'smoke-last-failure.json',
  )
  const smokeLauncher = path.join(
    path.dirname(path.dirname(output)),
    'MacOS',
    'browser-bridge-host',
  )
  try {
    const smoke = await spawn(
      process.execPath,
      [
        '--no-global-search-paths',
        '--input-type=module',
        '--eval',
        `import(${JSON.stringify(pathToFileURL(output).href)}).then(module => module.main())`,
      ],
      {
        env: {
          ...process.env,
          KEEL_BROWSER_BRIDGE_SMOKE: '1',
          KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH: smokeFailurePath,
          KEEL_BROWSER_BRIDGE_SMOKE_LAUNCHER: smokeLauncher,
        },
        stdioString: true,
        throws: false,
        timeout: 10_000,
      },
    )
    const smokeFailure = await readBrowserBridgeLastFailure({
      path: smokeFailurePath,
    })
    if (
      smoke.code === 0 ||
      smoke.stderr.includes('Could not resolve repo root') ||
      !smoke.stderr.includes('native host refused its launcher') ||
      smokeFailure?.code !==
        'KEEL_BROWSER_LAUNCHER_PARENT_NODE_PATH_UNTRUSTED'
    ) {
      throw new Error(
        `Browser bridge installed bundle smoke failed. Where: staged native host. Saw: code ${smoke.code}, signal ${smoke.signal ?? 'none'}, receipt ${smokeFailure?.code ?? 'missing'}, stdout ${smoke.stdout.slice(0, 500)}, stderr ${smoke.stderr.slice(0, 500)}; wanted a relocatable module that reaches launcher attestation. Fix: remove repository-root imports from the installed graph.`,
      )
    }
  } finally {
    await clearBrowserBridgeLastFailure({ path: smokeFailurePath })
  }
}

async function fileHashes(
  root: string,
  files: readonly string[],
): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  for (const relative of files) {
    hashes[relative] = crypto.hash(
      'sha256',
      await readFile(path.join(root, relative)),
      'hex',
    )
  }
  return hashes
}

export async function browserBridgeInstallSourceFingerprint(): Promise<string> {
  const bridgeRoot = path.dirname(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR)
  const extensionEntries = ['background.mts'].map(entry =>
    path.join(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR, entry),
  )
  const bundleFingerprint = await browserBridgeBundleInputFingerprint(
    [
      path.join(bridgeRoot, 'native', 'entry.mts'),
      path.join(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR, 'build.mts'),
      ...extensionEntries,
    ],
    REPO_ROOT,
    [path.join(REPO_ROOT, 'node_modules', 'rolldown', 'package.json')],
  )
  const compiler = await spawn('/usr/bin/clang++', ['--version'], {
    stdioString: true,
    timeout: 10_000,
  })
  const nodeRuntime = await resolveBrowserNodeRuntime()
  const inputs = [
    await browserBridgeSourceFingerprint(BROWSER_BRIDGE_EXTENSION_SOURCE_DIR),
    await browserBridgeSourceFingerprint(
      path.join(bridgeRoot, 'native-helper'),
    ),
    crypto.hash('sha256', await readFile(import.meta.filename), 'hex'),
    bundleFingerprint,
    compiler.stdout,
    browserNodeRuntimeFingerprint(nodeRuntime),
  ]
  return crypto.hash('sha256', inputs.join('\0'), 'hex')
}

async function signBrowserBridgeLocalTarget(
  target: string,
  identifier: string,
): Promise<void> {
  await spawn(
    '/usr/bin/codesign',
    ['--sign', '-', '--force', '--identifier', identifier, target],
    { timeout: 30_000 },
  )
}

export async function buildBrowserBridgeArtifactStage(
  active: string,
  sourceFingerprint: string,
): Promise<string> {
  const installation = browserBridgeInstallation()
  const extension = path.join(active, 'extension')
  const app = path.join(active, path.basename(installation.app))
  const receipt = path.join(active, path.basename(installation.receipt))
  const { contents, macOS, resources } = macOsAppPaths(app)
  await mkdir(macOS, { mode: 0o700, recursive: true })
  await mkdir(resources, { mode: 0o700, recursive: true })
  const fingerprint = await stageBrowserBridgeExtension(
    BROWSER_BRIDGE_EXTENSION_SOURCE_DIR,
    extension,
    sourceFingerprint,
  )
  for (const command of browserBridgeLocalCompileCommands(app)) {
    await spawn(command.command, command.args, { timeout: 120_000 })
  }
  const nodeSource = await resolveBrowserNodeRuntime()
  const nodeRuntime = path.join(macOS, 'node')
  await stageBrowserNodeRuntime(nodeSource, nodeRuntime)
  await bundleBrowserBridgeLocalHost(
    path.join(resources, 'native-host.generated.mjs'),
  )
  await writeFile(
    path.join(contents, 'Info.plist'),
    browserBridgeLocalInfoPlist(),
    {
      mode: 0o600,
    },
  )
  await signBrowserBridgeLocalTarget(
    nodeRuntime,
    'dev.vowen.vowen.browser_bridge',
  )
  await signBrowserBridgeLocalTarget(
    path.join(macOS, 'browser-bridge-authorizer'),
    'dev.vowen.vowen.browser_bridge.authorizer',
  )
  await signBrowserBridgeLocalTarget(
    path.join(macOS, 'browser-bridge-host'),
    'dev.vowen.vowen.browser_bridge',
  )
  await signBrowserBridgeLocalTarget(app, installation.host)
  await validateBrowserNodeRuntimeExecutable(nodeRuntime, {
    expectedVersion: nodeSource.version,
  })
  const receiptValue = {
    compatibility: BROWSER_BRIDGE_COMPATIBILITY,
    extensionFiles: await fileHashes(
      extension,
      await browserBridgeExtensionFiles(extension),
    ),
    extensionFingerprint: fingerprint,
    extensionId: installation.extensionId,
    files: await fileHashes(app, BROWSER_BRIDGE_INSTALL_FILES),
    host: installation.host,
    nodeVersion: nodeSource.version,
    sourceFingerprint,
    version: 1,
  }
  await writeFile(receipt, `${JSON.stringify(receiptValue)}\n`, { mode: 0o600 })
  const staged = await verifyBrowserBridgeArtifact({
    app,
    extensionPath: extension,
    receipt,
  })
  if (!staged.valid) {
    throw new Error(
      `Browser bridge staging is invalid. Where: ${active}. Saw: ${staged.errors.join('; ')}. Fix: inspect the local compiler and retry.`,
    )
  }
  return fingerprint
}

function browserBridgeHasPendingTransaction(
  pending: BrowserBridgePendingUpdate | undefined,
): pending is BrowserBridgePendingUpdate {
  return pending !== undefined && pending.phase !== 'queued'
}

async function installBrowserBridgeArtifactUnlocked(
  update: boolean,
): Promise<BrowserBridgeSetupResult> {
  const installation = browserBridgeInstallation()
  const current = await verifyBrowserBridgeInstallation()
  const pending = await readBrowserBridgePendingUpdate()
  if (browserBridgeHasPendingTransaction(pending)) {
    return {
      extensionId: installation.extensionId,
      extensionPath: installation.extensionPath,
      fingerprint: pending.targetFingerprint,
      nativeHostManifests: [...BROWSER_BRIDGE_LOCAL_MANIFESTS],
      status: 'deferred',
    }
  }
  if (current.valid && current.fingerprint && !update) {
    await writeBrowserBridgeLocalManifest()
    await ensureBrowserMaintenanceHost()
    await ensureBrowserBridgeRetryService()
    return {
      extensionId: installation.extensionId,
      extensionPath: installation.extensionPath,
      fingerprint: current.fingerprint,
      nativeHostManifests: [...BROWSER_BRIDGE_LOCAL_MANIFESTS],
    }
  }
  const maintenanceCapable = Boolean(
    await browserBridgePathStat(
      path.join(installation.extensionPath, 'maintenance-version.json'),
    ),
  )
  const canQueueWhileBusy =
    maintenanceCapable || Boolean(current.sourceFingerprint)
  if (
    !canQueueWhileBusy &&
    (await browserBridgePathStat(installation.receipt))
  ) {
    await assertBrowserBridgeIdle(current.sourceFingerprint)
  }
  const sourceFingerprint = await browserBridgeInstallSourceFingerprint()
  const reusable = await reusableBrowserBridgePendingUpdate(sourceFingerprint)
  if (reusable) {
    await ensureBrowserBridgeRetryService()
    return {
      extensionId: installation.extensionId,
      extensionPath: installation.extensionPath,
      fingerprint: reusable.targetFingerprint,
      nativeHostManifests: [...BROWSER_BRIDGE_LOCAL_MANIFESTS],
      status: 'deferred',
    }
  }
  await installBrowserMaintenanceHost()
  await installBrowserBridgeRetryService()
  await assertNoActiveBrowserBridgeTasks()
  const scratch = await mkdtemp(path.join(BROWSER_BRIDGE_LOCAL_ROOT, '.stage-'))
  const stagedActive = path.join(scratch, 'active')
  const previousActive = path.join(BROWSER_BRIDGE_LOCAL_ROOT, 'previous')
  try {
    await mkdir(stagedActive, { mode: 0o700 })
    const fingerprint = await buildBrowserBridgeArtifactStage(
      stagedActive,
      sourceFingerprint,
    )
    await assertNoActiveBrowserBridgeTasks()
    if (
      !canQueueWhileBusy &&
      (await browserBridgePathStat(installation.receipt))
    ) {
      await assertBrowserBridgeIdle(current.sourceFingerprint)
    }
    if ((await browserBridgeInstallSourceFingerprint()) !== sourceFingerprint) {
      throw new Error(
        'Browser build inputs changed. Where: extension staging. Saw a different source fingerprint; wanted the captured build generation. Fix: finish source changes and rerun ai:drive:setup.',
      )
    }
    if (canQueueWhileBusy) {
      await queueBrowserBridgeArtifact(
        stagedActive,
        sourceFingerprint,
        fingerprint,
        {
          bootstrapSourceFingerprint: maintenanceCapable
            ? undefined
            : current.sourceFingerprint,
        },
      )
      return {
        extensionId: installation.extensionId,
        extensionPath: installation.extensionPath,
        fingerprint,
        nativeHostManifests: [...BROWSER_BRIDGE_LOCAL_MANIFESTS],
        status: 'deferred',
      }
    }
    await activateBrowserBridgeArtifact({
      active: BROWSER_BRIDGE_LOCAL_ACTIVE,
      previous: previousActive,
      readManifest: readBrowserBridgeLocalManifest,
      restoreManifest: restoreBrowserBridgeLocalManifest,
      staged: stagedActive,
      verify: async () => {
        const installed = await verifyBrowserBridgeInstallation()
        if (!installed.valid || installed.fingerprint !== fingerprint) {
          throw new Error(
            `Browser bridge activation is invalid. Where: ${BROWSER_BRIDGE_LOCAL_ACTIVE}. Saw: ${installed.errors.join('; ')}. Fix: inspect the staged local artifact and retry.`,
          )
        }
      },
      writeManifest: writeBrowserBridgeLocalManifest,
    })
    return {
      extensionId: installation.extensionId,
      extensionPath: installation.extensionPath,
      fingerprint,
      nativeHostManifests: [...BROWSER_BRIDGE_LOCAL_MANIFESTS],
    }
  } catch (error) {
    throw error
  } finally {
    await safeDelete(scratch)
  }
}

export async function installBrowserBridgeArtifact(
  options?: { update?: boolean | undefined } | undefined,
): Promise<BrowserBridgeSetupResult> {
  const config = { __proto__: null, ...options }
  await prepareBrowserBridgeRuntime()
  await mkdir(BROWSER_BRIDGE_LOCAL_ROOT, { mode: 0o700, recursive: true })
  await assertPrivateDirectory(BROWSER_BRIDGE_LOCAL_ROOT)
  const result = await withBrowserBridgeSetupLock(
    BROWSER_BRIDGE_LOCAL_ROOT,
    async () =>
      await installBrowserBridgeArtifactUnlocked(config.update === true),
  )
  if (result.status === 'deferred') {
    const retried = await retryBrowserBridgePendingUpdate()
    if (retried === 'complete') {
      result.status = 'installed'
    }
  }
  return result
}
