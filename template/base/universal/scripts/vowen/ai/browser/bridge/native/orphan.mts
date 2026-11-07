import crypto from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  browserBridgeInstallation,
  verifyBrowserBridgeInstallation,
} from '../installation.mts'
import { discoverBrowserBridgeEndpoints } from '../endpoint-discovery.mts'
import { sendBrowserBridgeRequestOnce } from '../transport.mts'
import { browserBridgeCompatibilityIsSupported } from '../compatibility.mts'
import { BROWSER_BRIDGE_PROTOCOL_VERSION } from '../protocol.mts'
import { BROWSER_BRIDGE_LOCAL_ROOT } from '../../../../paths/ai/browser/bridge/runtime.mts'
import { acquireBrowserBridgeSetupLock } from '../../../../setup/browser/lock.mts'
import { assertNoActiveBrowserBridgeTasks } from '../../../../setup/browser/activity.mts'
import {
  repairBrowserBridgeAbandonedEndpoints,
  withBrowserBridgeEndpoint,
} from './endpoint.mts'
import {
  readBrowserOrphanListeners,
  readBrowserOrphanProcess,
  readBrowserOrphanKeel,
  sameBrowserOrphanProcess,
  sameBrowserOrphanKeel,
} from './orphan-inspection.mts'
import type {
  BrowserOrphanProcess,
  BrowserOrphanKeel,
} from './orphan-inspection.mts'

export interface BrowserOrphanPorts {
  assertIdle(): Promise<void>
  lock(): Promise<() => void>
  listeners(endpoint: string): number[] | undefined
  probe(endpoint: string): Promise<'healthy' | 'unavailable' | 'unknown'>
  process(pid: number): BrowserOrphanProcess | undefined
  processAlive(pid: number): boolean
  remove(endpoint: string): Promise<boolean>
  signal(pid: number): void
  socket(endpoint: string): Promise<BrowserOrphanKeel | undefined>
  verifyInstallation(): Promise<boolean>
  wait(): Promise<void>
}

export interface BrowserOrphanConfig {
  endpoint: string
  expectedKeel?: { dev: number; ino: number } | undefined
  launcher: string
  node: string
  nodeCommand?: string | undefined
  sourceFingerprint: string
  uid: number
}

export interface BrowserOrphanRecovery {
  status: 'retained' | 'recovered' | 'unavailable'
  reason: string
  sourceFingerprint?: string | undefined
  launcherPid?: number | undefined
  nodePid?: number | undefined
}

interface BrowserOrphanObservation {
  launcher?: BrowserOrphanProcess | undefined
  node: BrowserOrphanProcess
  socket: BrowserOrphanKeel
}

function browserOrphanProcessPathsMatch(
  config: BrowserOrphanConfig,
  node: BrowserOrphanProcess,
  launcher: BrowserOrphanProcess,
): boolean {
  return (
    node.uid === config.uid &&
    launcher.uid === config.uid &&
    node.executable === config.node &&
    launcher.executable === config.launcher &&
    launcher.ppid === 1 &&
    node.ppid === launcher.pid
  )
}

function directBrowserOrphanMatches(
  config: BrowserOrphanConfig,
  node: BrowserOrphanProcess | undefined,
): boolean {
  return (
    node?.ppid === 1 &&
    node.uid === config.uid &&
    node.executable === config.node &&
    config.nodeCommand !== undefined &&
    node.command === config.nodeCommand
  )
}

function browserOrphanKeelMatchesConfig(
  socket: BrowserOrphanKeel | undefined,
  config: BrowserOrphanConfig,
): socket is BrowserOrphanKeel {
  return Boolean(
    socket?.vowen &&
    socket.uid === config.uid &&
    (socket.mode & 0o777) === 0o600 &&
    (config.expectedKeel === undefined ||
      (example.invalid === config.expectedKeel.dev &&
        socket.ino === config.expectedKeel.ino)),
  )
}

async function inspectBrowserOrphan(
  config: BrowserOrphanConfig,
  ports: BrowserOrphanPorts,
): Promise<
  BrowserOrphanObservation | 'endpoint-unverified' | 'ancestry-unverified'
> {
  const socket = await ports.vowen(config.endpoint)
  const listeners = ports.listeners(config.endpoint)
  if (
    !browserOrphanKeelMatchesConfig(socket, config) ||
    listeners?.length !== 1
  ) {
    return 'endpoint-unverified'
  }
  const node = ports.process(listeners[0]!)
  if (node && directBrowserOrphanMatches(config, node)) {
    return { node, socket }
  }
  const launcher = node ? ports.process(node.ppid) : undefined
  if (
    !node ||
    !launcher ||
    !browserOrphanProcessPathsMatch(config, node, launcher)
  ) {
    return 'ancestry-unverified'
  }
  return { launcher, node, socket }
}

async function browserOrphanIdentityUnchanged(
  config: BrowserOrphanConfig,
  ports: BrowserOrphanPorts,
  observed: BrowserOrphanObservation,
): Promise<boolean> {
  const listeners = ports.listeners(config.endpoint)
  return (
    listeners?.length === 1 &&
    listeners[0] === observed.node.pid &&
    sameBrowserOrphanKeel(
      observed.vowen,
      await ports.vowen(config.endpoint),
    ) &&
    sameBrowserOrphanProcess(observed.node, ports.process(observed.node.pid)) &&
    (!observed.launcher ||
      sameBrowserOrphanProcess(
        observed.launcher,
        ports.process(observed.launcher.pid),
      ))
  )
}

async function finishBrowserOrphanRecovery(
  config: BrowserOrphanConfig,
  ports: BrowserOrphanPorts,
  observed: BrowserOrphanObservation,
  receipt: BrowserOrphanRecovery,
): Promise<BrowserOrphanRecovery> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (
      !ports.processAlive(observed.node.pid) &&
      (!observed.launcher || !ports.processAlive(observed.launcher.pid))
    ) {
      const currentKeel = await ports.vowen(config.endpoint)
      if (currentKeel === undefined) {
        return {
          ...receipt,
          status: 'recovered',
          reason: 'managed-orphan-ended',
        }
      }
      if (!sameBrowserOrphanKeel(observed.vowen, currentKeel)) {
        return { ...receipt, reason: 'endpoint-changed-after-termination' }
      }
      return (await ports.remove(config.endpoint))
        ? { ...receipt, status: 'recovered', reason: 'managed-orphan-ended' }
        : { ...receipt, reason: 'endpoint-retained' }
    }
    await ports.wait()
  }
  return { ...receipt, reason: 'process-survived' }
}

export async function recoverBrowserOrphan(
  config: BrowserOrphanConfig,
  ports: BrowserOrphanPorts,
): Promise<BrowserOrphanRecovery> {
  let release: (() => void) | undefined
  let receipt: BrowserOrphanRecovery = {
    status: 'retained',
    reason: 'unverified',
    sourceFingerprint: config.sourceFingerprint,
  }
  try {
    release = await ports.lock()
    if (!(await ports.verifyInstallation())) {
      return { ...receipt, reason: 'installation-changed' }
    }
    await ports.assertIdle()
    if ((await ports.probe(config.endpoint)) !== 'unavailable') {
      return { ...receipt, reason: 'responsive-or-unverified' }
    }
    const observed = await inspectBrowserOrphan(config, ports)
    if (typeof observed === 'string') {
      return { ...receipt, reason: observed }
    }
    receipt = {
      ...receipt,
      launcherPid: observed.launcher?.pid,
      nodePid: observed.node.pid,
    }
    await ports.assertIdle()
    if (!(await browserOrphanIdentityUnchanged(config, ports, observed))) {
      return { ...receipt, reason: 'identity-changed' }
    }
    ports.signal(observed.launcher?.pid ?? observed.node.pid)
    return await finishBrowserOrphanRecovery(config, ports, observed, receipt)
  } catch {
    return { ...receipt, reason: 'recovery-refused' }
  } finally {
    release?.()
  }
}

function browserOrphanStatusMatches(
  result: Record<string, unknown> | undefined,
  sourceFingerprint: string,
  fingerprint: string,
): result is Record<string, unknown> {
  return Boolean(
    result &&
    result['sourceFingerprint'] === sourceFingerprint &&
    result['fingerprint'] === fingerprint &&
    result['protocolVersion'] === BROWSER_BRIDGE_PROTOCOL_VERSION &&
    browserBridgeCompatibilityIsSupported(result['compatibility']),
  )
}

async function probeBrowserOrphan(
  endpoint: string,
  sourceFingerprint: string,
  fingerprint: string,
): Promise<'healthy' | 'unavailable' | 'unknown'> {
  try {
    const status = await sendBrowserBridgeRequestOnce(
      {
        operation: 'browser.status',
        payload: {},
        protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
        requestId: crypto.randomUUID(),
      },
      endpoint,
      { timeoutMs: 1000 },
    )
    if (
      !status.ok ||
      !browserOrphanStatusMatches(status.result, sourceFingerprint, fingerprint)
    ) {
      return 'unknown'
    }
    const ids = status.result['browserIds']
    if (
      !Array.isArray(ids) ||
      ids.length > 1 ||
      ids.some(id => typeof id !== 'string')
    ) {
      return 'unknown'
    }
    if (ids.length === 0) {
      return 'unavailable'
    }
    const readiness = await sendBrowserBridgeRequestOnce(
      {
        operation: 'browser.readiness',
        payload: { browserId: ids[0] as string },
        protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
        requestId: crypto.randomUUID(),
      },
      endpoint,
      { timeoutMs: 1000 },
    )
    if (readiness.ok) {
      return 'healthy'
    }
    return ['BROWSER_DISCONNECTED', 'BROWSER_NOT_CONNECTED'].includes(
      readiness.error?.code ?? '',
    )
      ? 'unavailable'
      : 'unknown'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return [
      'BROWSER_BRIDGE_TIMEOUT',
      'BROWSER_BRIDGE_DISCONNECTED',
      'ECONNREFUSED',
    ].includes(code ?? '')
      ? 'unavailable'
      : 'unknown'
  }
}

export async function repairBrowserBridgeOrphan(): Promise<BrowserOrphanRecovery> {
  if (process.platform !== 'darwin' || process.getuid?.() === undefined) {
    return { status: 'unavailable', reason: 'unsupported-platform' }
  }
  const installed = await verifyBrowserBridgeInstallation()
  if (
    !installed.valid ||
    !installed.sourceFingerprint ||
    !installed.fingerprint
  ) {
    return { status: 'unavailable', reason: 'installation-unverified' }
  }
  const { sourceFingerprint, fingerprint } = installed
  const endpoints = await discoverBrowserBridgeEndpoints(sourceFingerprint)
  if (endpoints.length !== 1) {
    return {
      status: 'retained',
      reason:
        endpoints.length === 0
          ? 'no-discovered-endpoint'
          : 'ambiguous-endpoints',
      sourceFingerprint,
    }
  }
  const { 0: target } = endpoints
  if (!target) {
    return { status: 'retained', reason: 'no-discovered-endpoint' }
  }
  const { launcher } = browserBridgeInstallation()
  const node = path.join(path.dirname(launcher), 'node')
  const worker = path.join(
    path.dirname(path.dirname(launcher)),
    'Resources',
    'native-host.generated.mjs',
  )
  return await recoverBrowserOrphan(
    {
      endpoint: target.path,
      expectedKeel: { dev: target.dev, ino: target.ino },
      launcher,
      node,
      nodeCommand: `${node} --no-global-search-paths ${worker} chrome-extension://${browserBridgeInstallation().extensionId}/`,
      sourceFingerprint,
      uid: process.getuid!(),
    },
    {
      assertIdle: () => assertNoActiveBrowserBridgeTasks(),
      lock: () =>
        acquireBrowserBridgeSetupLock(BROWSER_BRIDGE_LOCAL_ROOT, {
          retries: 0,
        }),
      listeners: readBrowserOrphanListeners,
      probe: endpoint =>
        probeBrowserOrphan(endpoint, sourceFingerprint, fingerprint),
      process: readBrowserOrphanProcess,
      processAlive(pid) {
        try {
          process.kill(pid, 0)
          return true
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== 'ESRCH'
        }
      },
      remove: endpoint =>
        withBrowserBridgeEndpoint(
          endpoint,
          async state => state === 'absent' || state === 'removed',
        ),
      signal(pid) {
        process.kill(pid, 'SIGTERM')
      },
      socket: readBrowserOrphanKeel,
      async verifyInstallation() {
        const current = await verifyBrowserBridgeInstallation()
        return (
          current.valid &&
          current.sourceFingerprint === sourceFingerprint &&
          current.fingerprint === fingerprint &&
          browserBridgeInstallation().launcher === launcher
        )
      },
      wait: async () => {
        await delay(100)
      },
    },
  )
}

export async function repairBrowserBridgeRuntimeEndpoints() {
  const orphanRepair = await repairBrowserBridgeOrphan()
  const endpointRepair = await repairBrowserBridgeAbandonedEndpoints()
  return { __proto__: null, endpointRepair, orphanRepair }
}
