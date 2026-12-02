#!/usr/bin/env node
/**
 * @file Enforce explicit state machines across core lifecycle, auth, browser,
 *   and publish modules:
 *
 *   1. `implicit-lifecycle-booleans` — flags files declaring 2+ paired mutable
 *      lifecycle booleans (`*Started`, `*Completed`, `*Finished`, `*Opened`,
 *      `*Closed`, `*Settled`, `*Answered`, `*Failed`, `*Entered`) without an
 *      explicit `createStateMachine`.
 *   2. `unguarded-duplicate-handoff` — ensures `browse/task.mts` guards against
 *      `awaiting-handoff` / `createStateMachine`, and `npm-browse-identity.mts`
 *      checks `handoffCount` / `state` before issuing `task.handoff(...)`.
 */

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached, toPosix } from './shared.mts'

export interface ExplicitStateMachineViolation {
  rule: 'implicit-lifecycle-booleans' | 'unguarded-duplicate-handoff'
  file: string
  message: string
}

export interface ExplicitStateMachineSummary {
  ok: boolean
  checkedFiles: number
  violations: ExplicitStateMachineViolation[]
}

const LIFECYCLE_BOOL_RE =
  /\blet\s+([a-zA-Z0-9_]*(?:Started|Completed|Finished|Opened|Closed|Settled|Answered|Failed|Entered))\s*(?::\s*boolean\s*)?=\s*(?:false|true)\b/gu

export function checkExplicitStateMachineSource(
  relPath: string,
  text: string,
): ExplicitStateMachineViolation[] {
  const violations: ExplicitStateMachineViolation[] = []
  const norm = toPosix(relPath)

  if (
    norm === '.vowen/scripts/browser/browse/task.mts' &&
    (!text.includes('createStateMachine') ||
      !text.includes('awaiting-handoff') ||
      !text.includes('activeHandoffTab'))
  ) {
    violations.push({
      rule: 'unguarded-duplicate-handoff',
      file: norm,
      message:
        'browse/task.mts must track BrowseTaskState via createStateMachine and guard against duplicate concurrent handoffs.',
    })
  }

  if (
    norm === '.vowen/scripts/registry/npm/npm-browse-identity.mts' &&
    text.includes('task.handoff(') &&
    (!text.includes('handoffCount') || !text.includes('handoff-completed'))
  ) {
    violations.push({
      rule: 'unguarded-duplicate-handoff',
      file: norm,
      message:
        'npm-browse-identity.mts must check task.handoffCount() / task.state() before calling task.handoff().',
    })
  }

  if (!text.includes('createStateMachine')) {
    const names = new Set<string>()
    for (const match of text.matchAll(LIFECYCLE_BOOL_RE)) {
      if (match[1]) {
        names.add(match[1])
      }
    }
    if (names.size >= 2) {
      violations.push({
        rule: 'implicit-lifecycle-booleans',
        file: norm,
        message: `Found ${names.size} paired mutable lifecycle booleans (${[...names].join(', ')}) without createStateMachine.`,
      })
    }
  }

  return violations
}

export function isExplicitStateMachineTarget(relPath: string): boolean {
  const norm = toPosix(relPath)
  if (
    !(norm.endsWith('.mts') || norm.endsWith('.mjs')) ||
    norm.includes('/test/') ||
    norm.startsWith('test/') ||
    norm.includes('.test.') ||
    norm.includes('.generated.') ||
    norm.includes('.validator.')
  ) {
    return false
  }
  return (
    norm.startsWith('src/') ||
    norm.startsWith('.vowen/scripts/browser/') ||
    norm.startsWith('.vowen/scripts/npm/') ||
    norm.startsWith('.vowen/scripts/registry/npm/') ||
    norm.startsWith('scripts/publish/')
  )
}

export function checkExplicitStateMachines(
  rootDir = REPO_ROOT,
): ExplicitStateMachineSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  if (index) {
    const candidateBuckets = [
      index.byTopDir.get('src'),
      index.bySubDir.get('.vowen/scripts'),
      index.bySubDir.get('scripts/publish'),
    ]
    for (let b = 0, bLen = candidateBuckets.length; b < bLen; b += 1) {
      const bucket = candidateBuckets[b]
      if (!bucket) {
        continue
      }
      for (let i = 0, { length } = bucket; i < length; i += 1) {
        const rel = bucket[i]!.rel
        if (isExplicitStateMachineTarget(rel)) {
          files.push(rel)
        }
      }
    }
  } else {
    files.push(
      '.vowen/scripts/browser/browse/task.mts',
      '.vowen/scripts/registry/npm/npm-browse-identity.mts',
    )
  }
  const cleanScope = openCleanBlobScope(
    rootDir,
    index,
    'explicit-state-machines',
  )
  const violations: ExplicitStateMachineViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    if (cleanScope?.isClean(rel)) {
      continue
    }
    const text = readTextCached(rootDir, rel)
    const fileViolations = checkExplicitStateMachineSource(rel, text)
    if (fileViolations.length === 0) {
      cleanScope?.markClean(rel)
    } else {
      violations.push(...fileViolations)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
  }
}

export function runCheckExplicitStateMachinesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkExplicitStateMachines(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Explicit state machines check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce explicit state machines and prevent duplicate Browse handoffs',
  help: 'Usage: node check-explicit-state-machines.mts [--json]',
  json: 'native',
  intents: ['check explicit state machines', 'audit state machines'],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckExplicitStateMachinesCli, meta)
}
