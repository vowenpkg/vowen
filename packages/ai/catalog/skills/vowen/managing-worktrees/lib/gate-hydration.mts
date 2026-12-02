import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '../../_shared/scripts/safe-delete.mts'
import { getEnvValue } from '../../../../../../../.vowen/scripts/paths/runtime.mts'
import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

import { sharedTemplateBasePath } from '../../../../../../../.vowen/scripts/paths/util.mts'
import { git } from '../../tidying-worktrees/lib/tidy-worktrees.mts'

export interface GateHydrationOptions {
  vowenDir?: string | undefined
}

const templateRelative = 'template'
const manifestRelative = 'scripts/repo/commit-sync/manifest/vowen-files.json'

async function cleanTemplateCommit(vowenDir: string): Promise<string> {
  if (
    !existsSync(sharedTemplateBasePath(vowenDir)) ||
    !existsSync(path.join(vowenDir, manifestRelative))
  ) {
    throw new Error(
      'Landing hydration failed at producer: expected a canonical template and vowen manifest. Select a complete clean Vowen checkout.',
    )
  }
  const dirty = await git(vowenDir, [
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    templateRelative,
    manifestRelative,
  ])
  if (dirty) {
    throw new Error(
      'Landing hydration refused at producer: template or manifest has uncommitted changes. Select a clean Vowen worktree.',
    )
  }
  return await git(vowenDir, ['rev-parse', 'HEAD'])
}

async function hydrateMemberFromTemplate(
  gateDir: string,
  vowenDir: string,
): Promise<void> {
  const commit = await cleanTemplateCommit(vowenDir)
  const snapshot = mkdtempSync(path.join(os.tmpdir(), 'vowen-land-template-'))
  const links: string[] = []
  try {
    await git(vowenDir, ['worktree', 'add', '--detach', snapshot, commit])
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
        // oxlint-disable-next-line vowen/no-force-delete -- own gate links
        safeDeleteSync(links[index]!, gateDir)
      }
    } finally {
      await git(vowenDir, ['worktree', 'remove', '--force', snapshot])
    }
  }
}

export async function hydrateGateWorktree(
  gateDir: string,
  options?: GateHydrationOptions | undefined,
): Promise<void> {
  const { vowenDir = getEnvValue('VOWEN_DIR') } = {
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
    if (vowenDir) {
      await hydrateMemberFromTemplate(gateDir, path.resolve(vowenDir))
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
