import { spawn as nodeSpawn } from 'node:child_process'
import { spawnSync as nodeSpawnSync } from 'node:child_process'

import type {
  ChildProcess,
  SpawnOptions,
  SpawnSyncOptions,
  SpawnSyncReturns,
} from 'node:child_process'

type VowenSpawnSyncOptions = SpawnSyncOptions & {
  stdioString?: boolean | undefined
  trim?: boolean | undefined
  stripAnsi?: boolean | undefined
}

export function spawnDetached(
  command: string,
  args: readonly string[],
  options?: Pick<SpawnOptions, 'cwd'> | undefined,
): ChildProcess | undefined {
  try {
    const child = nodeSpawn(command, [...args], {
      ...options,
      detached: true,
      stdio: 'ignore',
    })
    child.on('error', () => undefined)
    child.unref()
    return child
  } catch {
    return undefined
  }
}

export function spawnSync(
  command: string,
  args?: readonly string[] | undefined,
  options?: VowenSpawnSyncOptions | undefined,
): SpawnSyncReturns<string | Buffer> {
  const {
    stdioString = true,
    trim = true,
    stripAnsi = true,
    ...nativeOptions
  } = options ?? {}
  const result = nodeSpawnSync(command, args ? [...args] : [], {
    encoding: stdioString ? 'utf8' : 'buffer',
    ...nativeOptions,
  })

  if (stdioString) {
    for (const stream of ['stdout', 'stderr'] as const) {
      const value = result[stream]
      if (typeof value === 'string') {
        const normalized = trim ? value.trim() : value
        result[stream] = stripAnsi
          ? normalized.replace(
              /(?:\u001b\][\s\S]*?(?:\u0007|\u001b\\|\u009c)|[\u001b\u009b][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~])/gu,
              '',
            )
          : normalized
      }
    }
  }
  return result
}
