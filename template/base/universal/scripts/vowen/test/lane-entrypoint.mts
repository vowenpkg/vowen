import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { getScriptArgs } from '../process/script-output.mts'

export type TestLane = 'fast' | 'mid' | 'slow'

export interface RunTestLaneOptions {
  args?: readonly string[] | undefined
  execute?: ((command: string, args: string[]) => number | null) | undefined
}

export function runTestLane(
  lane: TestLane,
  options?: RunTestLaneOptions | undefined,
): number {
  const { args = getScriptArgs(), execute = executeNode } = {
    __proto__: null,
    ...options,
  } as RunTestLaneOptions
  const testScript = fileURLToPath(new URL('../test.mts', import.meta.url))
  return execute(process.execPath, [testScript, `--lane=${lane}`, ...args]) ?? 1
}

function executeNode(command: string, args: string[]): number | null {
  return spawnSync(command, args, { stdio: 'inherit' }).status
}
