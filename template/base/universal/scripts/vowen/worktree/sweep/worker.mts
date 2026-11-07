import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { getNodeChildProcess } from '@fleet/lib-stable/node/child-process'

import type { WorktreeSweepLifecycleConfig } from './lifecycle.mts'

export async function queueWorktreeSweep(
  config: WorktreeSweepLifecycleConfig,
): Promise<void> {
  const args = [
    fileURLToPath(new URL('./run.mts', import.meta.url)),
    '--repo',
    config.repoRoot,
    '--reason',
    config.reason,
    '--json',
  ]
  if (config.targetRef) {
    args.push('--target', config.targetRef)
  }
  if (config.candidatePath) {
    args.push('--candidate', config.candidatePath)
  }
  const child = getNodeChildProcess().spawn(process.execPath, args, {
    cwd: config.repoRoot,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  // oxlint-disable-next-line keel/no-bare-spawn-childproc-access -- Native detached ChildProcess; the promise wrapper drops detached mode.
  child.on('error', () => undefined)
  // oxlint-disable-next-line keel/no-bare-spawn-childproc-access -- Native detached ChildProcess must outlive its launching session.
  child.unref()
}
