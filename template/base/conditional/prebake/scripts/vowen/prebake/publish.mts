import { parseArgs } from 'node:util'

import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { runWorkflowDispatch } from '../registry/remote-dispatch.mts'
import { REPO_ROOT } from '../paths.mts'
import { runCapture } from '../registry/shared.mts'

async function defaultBranch(): Promise<string> {
  const symbolic = await runCapture(
    'git',
    ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
    REPO_ROOT,
  )
  if (symbolic.code === 0) {
    const branch = symbolic.output.trim().split('/').at(-1)
    if (branch) return branch
  }
  for (const branch of ['main', 'master']) {
    const result = await runCapture(
      'git',
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`],
      REPO_ROOT,
    )
    if (result.code === 0) return branch
  }
  throw new Error(
    'Default branch is unavailable. Where: origin remote. Saw no origin/HEAD, origin/main, or origin/master; wanted the repository default branch. Fix: fetch origin and retry.',
  )
}

export async function main(): Promise<number> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'dry-run': { type: 'boolean', default: false },
      only: { type: 'string', default: '' },
    },
    allowPositionals: false,
    strict: true,
  })
  const only = values.only?.trim() ?? ''
  if (only && !/^[a-z0-9][a-z0-9._-]*(,[a-z0-9][a-z0-9._-]*)*$/i.test(only)) {
    throw new Error(
      'Invalid prebake selection. Where: --only. Saw an invalid image-name list; wanted comma-separated declared names. Fix: pass names from docker.prebake.prebake.',
    )
  }
  const branch = await defaultBranch()
  return await runWorkflowDispatch(
    {
      workflow: 'publish-prebake.yml',
      ref: branch,
      inputs: { only },
    },
    { cwd: REPO_ROOT, dryRun: values['dry-run'] },
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: "dispatches this repository's default-branch prebake publisher",
  help: 'Usage: pnpm run prebake:publish [--only NAME[,NAME...]] [--dry-run] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
