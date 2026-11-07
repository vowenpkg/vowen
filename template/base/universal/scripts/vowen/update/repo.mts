import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { REPO_ROOT } from '../paths.mts'

export type ExecuteRepoUpdate = (
  command: string,
  args: readonly string[],
  options: { cwd: string; stdio: 'inherit' },
) => PromiseLike<unknown>

export async function runRepoUpdate(
  name: string,
  options: {
    apply?: boolean | undefined
    root?: string | undefined
    exists?: typeof existsSync | undefined
    execute?: ExecuteRepoUpdate | undefined
  } = {},
): Promise<void> {
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(name)) {
    throw new Error('Invalid repository update hook name')
  }
  const opts = { __proto__: null, ...options }
  const root = opts.root ?? REPO_ROOT
  const entry = path.join(root, 'scripts/repo/update', `${name}.mts`)
  if (!(opts.exists ?? existsSync)(entry)) {
    return
  }
  await (opts.execute ?? spawn)(
    process.execPath,
    [entry, ...(opts.apply ? [] : ['--dry-run'])],
    { cwd: root, stdio: 'inherit' },
  )
}
