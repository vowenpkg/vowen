import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '../../_shared/scripts/safe-delete.mts'
import { getEnvValue } from '../../../../../scripts/vowen/paths/runtime.mts'
import { spawn } from '../../../../../scripts/vowen/process/child-process.mts'

import { sharedTemplateBasePath } from '../../../../../scripts/vowen/paths/util.mts'
import { git } from '../../tidying-worktrees/lib/tidy-worktrees.mts'

export interface GateHydrationOptions {
  keelDir?: string | undefined
}

const templateRelative = 'template'
const manifestRelative = 'scripts/repo/commit-cascade/manifest/keel-files.json'

async function cleanTemplateCommit(keelDir: string): Promise<string> {
  if (
    !existsSync(sharedTemplateBasePath(keelDir)) ||
    !existsSync(path.join(keelDir, manifestRelative))
  ) {
    throw new Error(
      'Landing hydration failed at producer: expected a canonical template and keel manifest. Select a complete clean Keel checkout.',
    )
  }
  const dirty = await git(keelDir, [
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    templateRelative,
    manifestRelative,
  ])
  if (dirty) {
    throw new Error(
      'Landing hydration refused at producer: template or manifest has uncommitted changes. Select a clean Keel worktree.',
    )
  }
  return await git(keelDir, ['rev-parse', 'HEAD'])
}

async function hydrateMemberFromTemplate(
  gateDir: string,
  keelDir: string,
): Promise<void> {
  const commit = await cleanTemplateCommit(keelDir)
  const snapshot = mkdtempSync(path.join(os.tmpdir(), 'keel-land-template-'))
  const links: string[] = []
  try {
    await git(keelDir, ['worktree', 'add', '--detach', snapshot, commit])
    for (const relative of [templateRelative, manifestRelative]) {
      const destination = path.join(gateDir, relative)
      if (existsSync(destination)) {
        throw new Error(
          'Landing hydration refused at member: temporary template path already exists. Preserve the member path and inspect its layout.',
        )
      }
      mkdirSync(path.dirname(destination), { recursive: true })
      symlinkSync(
        path.join(snapshot, relative),
        destination,
        relative === templateRelative ? 'dir' : 'file',
      )
      links.push(destination)
    }
    await spawn(
      process.execPath,
      [
        path.join(snapshot, 'scripts/repo/bootstrap/vowen.mjs'),
        '--dest',
        gateDir,
        '--from-template',
        '--preserve-tracked',
      ],
      {
        cwd: gateDir,
        stdio: 'pipe',
        stdioString: true,
      },
    )
  } finally {
    try {
      for (let index = links.length - 1; index >= 0; index -= 1) {
        // oxlint-disable-next-line keel/no-force-delete -- own gate links
        safeDeleteSync(links[index]!, gateDir)
      }
    } finally {
      await git(keelDir, ['worktree', 'remove', '--force', snapshot])
    }
  }
}

export async function hydrateGateWorktree(
  gateDir: string,
  options?: GateHydrationOptions | undefined,
): Promise<void> {
  const { keelDir = getEnvValue('KEEL_DIR') } = {
    __proto__: null,
    ...options,
  } as GateHydrationOptions
  const bootstrap = path.join(gateDir, 'scripts/repo/bootstrap/vowen.mjs')
  if (existsSync(sharedTemplateBasePath(gateDir))) {
    await spawn(
      process.execPath,
      [bootstrap, '--from-template', '--preserve-tracked'],
      {
        cwd: gateDir,
        stdio: 'pipe',
        stdioString: true,
      },
    )
  } else if (existsSync(bootstrap)) {
    if (keelDir) {
      await hydrateMemberFromTemplate(gateDir, path.resolve(keelDir))
    } else {
      await spawn(process.execPath, [bootstrap], {
        cwd: gateDir,
        stdio: 'pipe',
        stdioString: true,
      })
    }
  }
  if (await git(gateDir, ['diff', '--name-only', 'HEAD'])) {
    throw new Error(
      'Landing hydration refused at gate: bootstrap changed committed files. Fix the committed bootstrap inputs before landing.',
    )
  }
}
