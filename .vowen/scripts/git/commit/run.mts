#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import {
  getScriptArgs,
  writeScriptStdout,
} from '../../process/script-output.mts'
import { captureDeliveryCandidate, deliveryGit } from './candidate.mts'
import { resolveDeliveryPrRoute } from '../../github/pr/run.mts'
import { readDeliveryRecord } from './state.mts'
import { runDelivery, validateDeliveryId } from './transaction/run.mts'

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Deliver explicit file edits through a signed commit and verified admin push or contributor PR, with resumable state.',
  help: [
    'Usage: pnpm run git:commit --message "fix(scope): description" <files...>',
    '       pnpm run git:commit --resume <delivery-id>',
    '       pnpm run git:commit doctor [--fix] [files...]',
    '',
    '--repo-root <path>     Target checkout.',
    '--pr                   Deliver through a PR, including for admins.',
    '--pr-number <number>   Append to this exact open PR.',
    '--target-repo <owner/repo>  Upstream base for fork PRs.',
    '--json                 Return the delivery receipt with timings.',
    '',
    'PRs with more than 60 changed files receive the skip-pr-file-count label when the target repository has it.',
    '',
    'Use a topic worktree and list individual unstaged files, including deletions.',
    'Resume preserves the captured candidate; changed inputs require a new delivery.',
    'Doctor is read-only. Doctor --fix --resume reconciles the saved delivery.',
    'CI and cleanup are reported separately from remote delivery.',
  ].join('\n'),
  json: 'result',
}

export function parseDeliveryCli() {
  const { values, positionals } = parseArgs({
    args: getScriptArgs(),
    allowPositionals: true,
    strict: true,
    options: {
      message: { type: 'string' },
      resume: { type: 'string' },
      'repo-root': { type: 'string' },
      pr: { type: 'boolean' },
      'pr-number': { type: 'string' },
      'target-repo': { type: 'string' },
      fix: { type: 'boolean' },
    },
  })
  const doctor = positionals[0] === 'doctor'
  const paths = doctor ? positionals.slice(1) : positionals
  const repoRoot = path.resolve(values['repo-root'] ?? REPO_ROOT)
  const prNumber =
    values['pr-number'] === undefined ? undefined : Number(values['pr-number'])
  if (
    prNumber !== undefined &&
    (!Number.isSafeInteger(prNumber) || prNumber < 1)
  ) {
    throw new Error('Invalid PR number. Fix: pass a positive integer.')
  }
  return { __proto__: null, values, paths, repoRoot, prNumber, doctor }
}

export function validateDeliveryCli(
  config: ReturnType<typeof parseDeliveryCli>,
): void {
  const { values, paths, prNumber, doctor } = config
  if (
    values.resume &&
    (paths.length ||
      values.message ||
      values.pr ||
      prNumber !== undefined ||
      values['target-repo'])
  ) {
    throw new Error(
      'Resume options change delivery identity. Fix: pass only --resume, --repo-root and output options.',
    )
  }
  if (values.fix && (!doctor || !values.resume)) {
    throw new Error(
      'Doctor fix needs a saved delivery. Fix: use doctor --fix --resume <id>.',
    )
  }
}

export async function main() {
  const config = parseDeliveryCli()
  validateDeliveryCli(config)
  const { values, paths, repoRoot, prNumber, doctor } = config
  if (doctor && !values.fix) {
    if (values.resume) {
      validateDeliveryId(values.resume)
      return {
        __proto__: null,
        exitCode: 0,
        data: readDeliveryRecord(values.resume),
      }
    }
    const sourceBranch = deliveryGit(repoRoot, [
      'branch',
      '--show-current',
    ]).trim()
    const route = await resolveDeliveryPrRoute({
      cwd: repoRoot,
      sourceBranch,
      prNumber,
      targetRepo: values['target-repo'],
      forcePr: values.pr,
    })
    const candidate = paths.length
      ? captureDeliveryCandidate(repoRoot, paths)
      : undefined
    return {
      __proto__: null,
      exitCode: route.route === 'blocked' ? 1 : 0,
      data: { route, candidate },
    }
  }
  const data = await runDelivery({
    repoRoot,
    paths,
    message: values.message,
    resumeId: values.resume,
    forcePr: values.pr,
    prNumber,
    targetRepo: values['target-repo'],
  })
  writeScriptStdout(
    `${data.id}: ${data.phase}${data.error ? ` — ${data.error}` : ''}\n`,
  )
  return {
    __proto__: null,
    exitCode: data.delivered && !data.error ? 0 : 1,
    data,
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
