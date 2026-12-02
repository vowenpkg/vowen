#!/usr/bin/env node
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { resolveDefaultBranch } from '../../../../packages/ai/catalog/skills/vowen/shared/scripts/git-default-branch.mts'
import { gitSync } from '../../git/exec.mts'
import { createWorktreeWithCow } from './cow.mts'
import type { WorktreeCowSummary } from './cow.mts'
import { readAgentWorktreeCreatorIdentity } from '../ownership.mts'
import {
  readAgentWorktreeScope,
  validateAgentWorktreeScope,
  writeAgentWorktreeScope,
} from '../agent/scope.mts'
import {
  listWorktrees,
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../git/worktree.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'

export interface CreateWorktreeOptions {
  readonly agent?: string | undefined
  readonly repo?: string | undefined
  readonly base?: string | undefined
  readonly branch?: string | undefined
  readonly scope?: readonly string[] | undefined
}

export interface CreatedWorktree {
  readonly path: string
  readonly branch: string
  readonly base: string
  readonly cow?: WorktreeCowSummary | undefined
}

function worktreeGit(repo: string, args: readonly string[]): string {
  const result = gitSync(args, { cwd: repo })
  if (result.status !== 0) {
    throw new Error(
      `Worktree Git command failed. Where: ${repo}. Saw: exit ${result.status}; wanted: exit 0. Fix: resolve the Git error and retry. ${String(result.stderr ?? '').trim()}`,
    )
  }
  return String(result.stdout ?? '').trim()
}

export async function createScopedAgentWorktree(
  feature: string,
  options?: CreateWorktreeOptions | undefined,
): Promise<CreatedWorktree> {
  const opts = { __proto__: null, ...options } as CreateWorktreeOptions
  const scope = validateAgentWorktreeScope(
    opts.agent ?? '',
    feature,
    opts.scope ?? [],
  )
  const creator = readAgentWorktreeCreatorIdentity()
  if (!creator) {
    throw new Error(
      'Worktree creator is unknown. Where: harness session. Saw: no unique session identity; wanted: an active agent session. Fix: run worktree:create from the active harness.',
    )
  }
  const identity = { ...scope, actorId: creator.actorId }
  const repo = opts.repo ?? REPO_ROOT
  const duplicate = listWorktrees(repo).find(entry => {
    const existing = readAgentWorktreeScope(entry.path)
    return (
      existing?.actorId === identity.actorId &&
      existing.feature === identity.feature
    )
  })
  if (duplicate) {
    throw new Error(
      `Agent feature already has a worktree. Where: ${identity.agent}/${identity.feature}. Saw: ${duplicate.path}; wanted: one worktree per agent and feature. Fix: continue in the reported worktree or choose a new feature slug.`,
    )
  }
  const base = opts.base ?? (await resolveDefaultBranch({ cwd: repo }))
  const revision = worktreeGit(repo, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    `${base}^{commit}`,
  ])
  if (opts.branch) {
    worktreeGit(repo, ['check-ref-format', '--branch', opts.branch])
  }
  const directory = worktreePathFor(`${identity.agent}-${identity.feature}`)
  const branch = opts.branch ?? `work/${path.basename(directory)}`
  let worktreeAdded = false
  let cow: WorktreeCowSummary | undefined
  try {
    const outcome = createWorktreeWithCow({
      repo,
      directory,
      branch,
      revision,
      runGit: (cwd, args) => gitSync(args, { cwd }),
      onWorktreeAdded: () => {
        worktreeAdded = true
      },
    })
    cow = outcome.cow
    writeAgentWorktreeScope(directory, identity)
  } catch (error) {
    if (worktreeAdded) {
      try {
        worktreeGit(repo, ['worktree', 'remove', '--force', directory])
        worktreeGit(repo, ['branch', '-D', branch])
      } catch {}
    }
    releaseWorktreeReservation(directory)
    throw error
  }
  return cow?.enabled
    ? { path: directory, branch, base: revision, cow }
    : { path: directory, branch, base: revision }
}

export async function main(): Promise<ScriptResult> {
  const { values, positionals } = parseArgs({
    args: getScriptArgs(),
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      branch: { type: 'string' },
      agent: { type: 'string' },
      repo: { type: 'string' },
      scope: { type: 'string', multiple: true },
    },
    strict: true,
  })
  if (positionals.length !== 1) {
    throw new Error(
      'Missing worktree feature. Where: command arguments. Saw: an invalid feature count; wanted: one feature slug. Fix: run pnpm run worktree:create <feature> --agent <alias> --scope <repo-path>.',
    )
  }
  const data = await createScopedAgentWorktree(positionals[0]!, values)
  if (!isJsonRequested(process.argv.slice(2))) {
    writeScriptStdout(`${data.path}\n`)
  }
  return { exitCode: 0, data }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'create a scoped agent worktree in the private system temporary directory',
  help: 'Usage: pnpm run worktree:create <feature> --agent <alias> --scope <repo-path> [--scope <repo-path> ...] [--base revision] [--branch branch] [--repo path] [--json]',
  json: 'result',
  intents: [
    'create git worktree',
    'create scoped agent worktree',
    'spin up new worktree',
  ],
  replaces: ['git worktree add'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
