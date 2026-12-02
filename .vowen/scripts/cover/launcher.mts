import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { resolvePnpmCommand } from '../process/pnpm-command.mts'
export { resolvePnpmEntry } from '../process/pnpm-command.mts'

export function resolveCoverageLauncher(
  args: string[],
  cwd: string,
): { command: string; args: string[] } {
  if (args[0] === 'run' && args[1] === 'cover:types') {
    return {
      command: process.execPath,
      args: [
        path.join(cwd, '.vowen/scripts/cover/types/run.mts'),
        ...args.slice(2),
      ],
    }
  }
  if (args[0] === 'exec' && args[1] === 'vitest') {
    // Skip package-manager startup inside the test budget and keep this Node runtime.
    const require = createRequire(path.join(cwd, 'package.json'))
    const packagePath = require.resolve('vitest/package.json')
    return {
      command: process.execPath,
      args: [
        path.join(path.dirname(packagePath), 'vitest.mjs'),
        ...args.slice(2),
      ],
    }
  }
  return resolvePnpmCommand(args)
}
