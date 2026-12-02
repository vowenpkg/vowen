#!/usr/bin/env node
/**
 * @file Thin entry — `release:github`. Dispatches the repo's
 *   release-github.yml workflow so the release cut runs in CI. DRY-RUN by
 *   default (mirrors the workflow's own `release: false` default — the
 *   dispatch runs the gate + plan, no mutations); pass `--release` to cut
 *   the release for real. The repo-side release-github.yml requires a `tag`
 *   input on manual dispatch, tag pushes resolve it from the pushed ref, so
 *   `--tag v<version>` names the already-pushed tag to release. Only inputs
 *   the target workflow declares are ever sent — GitHub rejects a dispatch
 *   carrying an undeclared input (a `release-as` input was once sent here
 *   and every real dispatch failed). `--repo` lets a member dispatch ITS OWN
 *   workflow. Fail-soft — main() catches, logs, sets a non-zero exit code;
 *   never throws.
 *   CLI: remote:github:release [--release] [--tag <vX.Y.Z>]
 *   [--repo <owner/name>] [--ref <branch|tag>] [--dry-run]
 *   `--dry-run` is a LOCAL preview of the `gh` command, nothing is dispatched;
 *   `--release` controls whether the dispatched CI run mutates vs. plans.
 */

import { getScriptArgs } from '../../process/script-output.mts'
import process from 'node:process'

import { parseArgs } from 'node:util'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { runWorkflowDispatch } from '../../registry/remote-dispatch.mts'
import type { WorkflowDispatchSpec } from '../../registry/remote-dispatch.mts'
import { logger } from '../../registry/shared.mts'

// The dispatched workflow. Kept in sync with
// .github/workflows/release-github.yml (drift is pinned by the dispatch-args
// parity spec in test/repo/unit/release/github/remote.test.mts).
export const GITHUB_RELEASE_WORKFLOW = 'release-github.yml'

export interface GithubReleaseDispatchArgs {
  release: boolean
  tag: string | undefined
  repo: string | undefined
  ref: string | undefined
  dryRun: boolean
}

/**
 * Parse `release:github` flags. `--release` flips CI out of dry-run;
 * `--tag` names the already-pushed tag to release (the repo-side workflow
 * requires it on a manual dispatch); `--repo`, `--ref`
 * optional; `--dry-run` previews the `gh` command locally. Non-strict so an
 * unknown flag never crashes the fail-soft entry.
 */
export function parseGithubReleaseArgs(
  argv: readonly string[],
): GithubReleaseDispatchArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      release: { default: false, type: 'boolean' },
      tag: { type: 'string' },
      repo: { type: 'string' },
      ref: { type: 'string' },
      'dry-run': { default: false, type: 'boolean' },
    },
    allowPositionals: true,
    strict: false,
  })
  return {
    release: !!values['release'],
    tag:
      typeof values['tag'] === 'string' && values['tag']
        ? values['tag']
        : undefined,
    repo: typeof values['repo'] === 'string' ? values['repo'] : undefined,
    ref: typeof values['ref'] === 'string' ? values['ref'] : undefined,
    dryRun: !!values['dry-run'],
  }
}

/**
 * The `workflow_dispatch` inputs for release-github.yml. Pure. Always sends
 * `release` (false = the CI dry-run default) and forwards `tag` ONLY when set.
 *
 * Send nothing the target workflow does not declare: GitHub rejects the whole
 * dispatch on an undeclared input, so every optional input stays opt-in and the
 * declared set is the contract. `tag` is a base-preset input; the vowen
 * override declares only `release` and `release-as`.
 * `release-as` is deliberately NOT sent: the repo-side release-github.yml
 * releases an existing pushed tag and declares no such input — dispatching
 * it made GitHub reject every real release cut.
 */
export function buildGithubReleaseInputs(
  args: GithubReleaseDispatchArgs,
): Record<string, string> {
  const inputs: Record<string, string> = {
    release: String(args.release),
  }
  if (args.tag !== undefined) {
    inputs['tag'] = args.tag
  }
  return inputs
}

export function buildGithubReleaseSpec(
  args: GithubReleaseDispatchArgs,
): WorkflowDispatchSpec {
  return {
    workflow: GITHUB_RELEASE_WORKFLOW,
    repo: args.repo,
    ref: args.ref,
    inputs: buildGithubReleaseInputs(args),
  }
}

export async function main(): Promise<void> {
  const args = parseGithubReleaseArgs(getScriptArgs())
  const mode = args.release ? 'RELEASE (real)' : 'CI dry-run'
  logger.log(
    `remote github release — ${mode}` +
      `${args.tag ? ` (tag ${args.tag})` : ''}` +
      `${args.repo ? `, repo ${args.repo}` : ''}` +
      `${args.dryRun ? ' [local dry-run: not dispatched]' : ''}`,
  )
  const code = await runWorkflowDispatch(buildGithubReleaseSpec(args), {
    dryRun: args.dryRun,
  })
  if (code !== 0) {
    process.exitCode = code
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'dispatches the repo release-github.yml workflow so the release cut runs in CI',
  help: `Usage: pnpm run release:github [flags]

  --release            cut the release for real (the dispatched CI run defaults to dry-run)
  --tag <vX.Y.Z>       the already-pushed tag to release (required on manual dispatch)
  --repo <owner/name>  dispatch another repo's workflow
  --ref <branch|tag>   the ref to dispatch on
  --dry-run            local preview of the gh command; nothing is dispatched`,
  json: 'result',
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not execute the CLI.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
