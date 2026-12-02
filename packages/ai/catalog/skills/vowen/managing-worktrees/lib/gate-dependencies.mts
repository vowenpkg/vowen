import { existsSync, symlinkSync } from 'node:fs'
import path from 'node:path'

import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

import { withHeavyJob } from '../../../../../../../.vowen/scripts/process/job/heavy/admission.mts'
import { resolvePnpmCommand } from '../../../../../../../.vowen/scripts/process/pnpm-command.mts'
import { hasTypePreparation } from '../../../../../../../.vowen/scripts/types/prepare.mts'
import { git } from '../../tidying-worktrees/lib/tidy-worktrees.mts'

async function linkPackageModules(
  repoDir: string,
  gateDir: string,
): Promise<string[]> {
  const tracked = await git(gateDir, ['ls-files', '-z', '*package.json'])
  const hydrated = await git(gateDir, [
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
    '*package.json',
  ])
  const entries = [
    ...new Set([...tracked.split('\0'), ...hydrated.split('\0')]),
  ]
  const created: string[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (!entry || entry.includes('node_modules/')) {
      continue
    }
    const dir = path.posix.dirname(entry)
    if (dir === '.') {
      continue
    }
    const from = path.join(repoDir, dir, 'node_modules')
    const to = path.join(gateDir, dir, 'node_modules')
    if (!existsSync(from) || existsSync(to) || !existsSync(path.dirname(to))) {
      continue
    }
    try {
      symlinkSync(from, to, 'dir')
      created.push(to)
    } catch {
      // A missing link remains visible to the mandatory type gate.
    }
  }
  return created
}

export async function prepareGateDependencies(
  repoDir: string,
  gateDir: string,
): Promise<string[]> {
  if (hasTypePreparation(gateDir)) {
    await withHeavyJob({
      job: 'type',
      root: gateDir,
      async run() {
        const invocation = resolvePnpmCommand([
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
        ])
        await spawn(invocation.command, invocation.args, {
          cwd: gateDir,
          stdio: 'pipe',
          stdioString: true,
        })
      },
    })
    if (await git(gateDir, ['diff', '--name-only', 'HEAD'])) {
      throw new Error(
        'Landing dependency setup failed. Where: gate worktree. Saw changed tracked files; wanted committed dependency inputs. Fix the committed installation inputs before landing.',
      )
    }
    return []
  }
  const linked: string[] = []
  const primaryModules = path.join(repoDir, 'node_modules')
  const gateModules = path.join(gateDir, 'node_modules')
  if (existsSync(primaryModules) && !existsSync(gateModules)) {
    symlinkSync(primaryModules, gateModules, 'dir')
    linked.push(gateModules)
  }
  linked.push(...(await linkPackageModules(repoDir, gateDir)))
  return linked
}
