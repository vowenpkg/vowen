#!/usr/bin/env node

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import process from 'node:process'

import { actedOnPath, isKeelTarget } from '../_shared/vowen-context.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  BUMP_SUBJECT_RE,
  bumpCommitMessage,
  committedBumpBasenames,
  isVersionTagCommand,
  missingBumpFiles,
  versionTagTargetCommitish,
} from './bump-commit-parsing.mts'

function renderBumpBundlingRefusal(missing: readonly string[]): string {
  return (
    [
      'version-bump-order-guard: bump commit omits required release files - package.json and CHANGELOG.md must ship together.',
      `saw: ${missing.join(', ')} missing.`,
      'fix: commit package.json and CHANGELOG.md with the version bump.',
    ].join('\n') + '\n'
  )
}

function tagOrderingRefusal(
  cwd: string,
  targetCommitish: string | undefined,
): string | undefined {
  const args = ['log', '-1', '--pretty=%s']
  if (targetCommitish !== undefined) {
    args.push(targetCommitish)
  }
  const result = spawnSync('git', args, { cwd })
  if (result.status !== 0) {
    return undefined
  }
  const subject = String(result.stdout).trim()
  if (BUMP_SUBJECT_RE.test(subject)) {
    return undefined
  }
  return (
    [
      'version-bump-order-guard: release tag targets a non-bump commit - release tags must name the version-bump commit.',
      `where: ${cwd}; saw: ${subject || 'no commit subject'}.`,
      'fix: create the tag at the version-bump commit.',
    ].join('\n') + '\n'
  )
}

export const check = bashGuard(async (command, payload) => {
  if (!isKeelTarget(payload)) {
    return undefined
  }
  const bumpMsg = bumpCommitMessage(command)
  const isTag = isVersionTagCommand(command)
  if (!bumpMsg && !isTag) {
    return undefined
  }
  const cwd = actedOnPath(payload)
  if (bumpMsg) {
    const missing = missingBumpFiles(committedBumpBasenames(command, cwd))
    if (missing.length) {
      return block(renderBumpBundlingRefusal(missing))
    }
    if (!isTag) {
      return undefined
    }
  }
  if (!isTag) {
    return undefined
  }
  const refusal = tagOrderingRefusal(cwd, versionTagTargetCommitish(command))
  if (refusal && process.env['KEEL_DEBUG']) {
    process.stderr.write(`[version-bump-order-guard] ${refusal}`)
  }
  return refusal ? block(refusal) : undefined
})

export const hook = defineHook({
  bypass: ['version-bump-order'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  mode: 'keel',
  type: 'guard',
})

void runHook(hook, import.meta.url)
