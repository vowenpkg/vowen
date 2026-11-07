import { chmod, lstat, readdir } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'

import { BROWSER_BRIDGE_RUNTIME_DIR } from '../../../../paths/ai/browser/bridge/runtime.mts'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import {
  browserBridgeEndpointRecoveryPath,
  withBrowserBridgeEndpointLock,
} from './endpoint/lock.mts'
import {
  lstatEndpointIfPresent,
  recoverBrowserBridgeEndpoint,
  recoverLockedBrowserBridgeEndpoint,
} from './endpoint/recovery.mts'
import {
  BrowserBridgeStartupError,
  browserBridgeStartupFailureDetails,
} from '../diagnostics.mts'

export type BrowserEndpointState =
  | 'absent'
  | 'removed'
  | 'live'
  | 'unsafe'
  | 'unknown'

async function browserEndpointProbe(
  endpoint: string,
): Promise<boolean | undefined> {
  return await new Promise(resolve => {
    const client = net.createConnection(endpoint)
    function finish(value: boolean | undefined): void {
      client.destroy()
      resolve(value)
    }
    client.setTimeout(500, () => finish(undefined))
    client.once('connect', () => finish(true))
    client.once('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ECONNREFUSED' ? false : undefined),
    )
  })
}

async function removeAbandonedBrowserEndpoint(
  endpoint: string,
): Promise<BrowserEndpointState> {
  const original = await lstat(endpoint).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    },
  )
  if (!original) {
    return 'absent'
  }
  if (
    !original.isKeel() ||
    original.uid !== process.getuid?.() ||
    (original.mode & 0o777) !== 0o600
  ) {
    return 'unsafe'
  }
  const active = await browserEndpointProbe(endpoint)
  if (active !== false) {
    return active ? 'live' : 'unknown'
  }
  const current = await lstat(endpoint).catch(() => undefined)
  if (
    !current ||
    current.dev !== original.dev ||
    current.ino !== original.ino ||
    !current.isKeel() ||
    current.uid !== original.uid ||
    (current.mode & 0o777) !== 0o600
  ) {
    return 'unknown'
  }
  await safeDelete(endpoint)
  return 'removed'
}

export async function withBrowserBridgeEndpoint<T>(
  endpoint: string,
  operation: (state: BrowserEndpointState) => Promise<T>,
): Promise<T> {
  return await withBrowserBridgeEndpointLock(endpoint, async () => {
    const recovery = await lstat(
      browserBridgeEndpointRecoveryPath(endpoint),
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (
      recovery &&
      (!(await browserEndpointRecoveryIsAdmissible(endpoint)) ||
        !(await recoverLockedBrowserBridgeEndpoint(endpoint, {
          recoveryInfo: recovery,
        })))
    ) {
      throw new Error(
        'Browser endpoint recovery is pending. Where: native startup. Saw a retained teardown record; wanted completed recovery before binding. Fix: run ai:drive:doctor --fix.',
      )
    }
    return await operation(await removeAbandonedBrowserEndpoint(endpoint))
  })
}

async function browserEndpointRecoveryIsAdmissible(
  endpoint: string,
): Promise<boolean> {
  const current = await lstatEndpointIfPresent(endpoint)
  return current === undefined || current.isDirectory()
}

export async function listenBrowserBridgeEndpoint(
  server: net.Server,
  endpoint: string,
): Promise<Stats> {
  try {
    return await withBrowserBridgeEndpoint(endpoint, async state => {
      if (state !== 'absent' && state !== 'removed') {
        throw new BrowserBridgeStartupError(
          new Error(
            `Browser bridge endpoint is unavailable. Where: native startup. Saw ${state}; wanted an absent or verified abandoned endpoint. Fix: run ai:drive:doctor --fix.`,
          ),
          'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
          'native messaging endpoint startup failed',
          {
            causeCode: `ENDPOINT_STATE_${state.toUpperCase()}`,
            stage: 'endpoint-state',
          },
        )
      }
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(endpoint, resolve)
      }).catch(error => {
        throw new BrowserBridgeStartupError(
          error,
          'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
          'native messaging endpoint startup failed',
          browserBridgeStartupFailureDetails(error, 'endpoint-listen'),
        )
      })
      await chmod(endpoint, 0o600).catch(error => {
        throw new BrowserBridgeStartupError(
          error,
          'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
          'native messaging endpoint startup failed',
          browserBridgeStartupFailureDetails(error, 'endpoint-permissions'),
        )
      })
      return await lstat(endpoint).catch(error => {
        throw new BrowserBridgeStartupError(
          error,
          'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
          'native messaging endpoint startup failed',
          browserBridgeStartupFailureDetails(error, 'endpoint-identity'),
        )
      })
    })
  } catch (error) {
    if (error instanceof BrowserBridgeStartupError) {
      throw error
    }
    throw new BrowserBridgeStartupError(
      error,
      'KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED',
      'native messaging endpoint startup failed',
      browserBridgeStartupFailureDetails(error, 'endpoint-claim'),
    )
  }
}

export async function repairBrowserBridgeAbandonedEndpoints(
  options: { root?: string | undefined } = {},
): Promise<Array<{ name: string; state: BrowserEndpointState }>> {
  const root = options.root ?? BROWSER_BRIDGE_RUNTIME_DIR
  const result: Array<{ name: string; state: BrowserEndpointState }> = []
  const entries = await readdir(root).catch(
    (error: NodeJS.ErrnoException): string[] => {
      if (error.code === 'ENOENT') {
        return []
      }
      throw error
    },
  )
  const names = [
    ...new Set(
      entries.flatMap(entry => {
        const endpoint = entry.replace(/\.recovery\.json$/u, '')
        return /^bridge-[a-f\d]{16}-[a-f\d]{16}\.sock(?:\.lock)?$/u.test(
          endpoint,
        )
          ? [endpoint.replace(/\.lock$/u, '')]
          : []
      }),
    ),
  ].slice(0, 16)
  for (let index = 0, { length } = names; index < length; index += 1) {
    const name = names[index]!
    let state: BrowserEndpointState = 'unknown'
    try {
      const endpoint = path.join(root, name)
      const recovery = entries.includes(`${name}.recovery.json`)
      state = recovery
        ? (await recoverBrowserBridgeEndpoint(endpoint))
          ? 'removed'
          : 'unknown'
        : await withBrowserBridgeEndpoint(endpoint, async observed => observed)
    } catch {
      state = 'unknown'
    }
    if (
      state === 'absent' &&
      entries.includes(`${name}.lock`) &&
      !entries.includes(name)
    ) {
      state = 'removed'
    }
    result.push({ name, state })
  }
  return result
}
