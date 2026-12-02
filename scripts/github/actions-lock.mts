#!/usr/bin/env node
/**
 * @file Deterministic `.github/workflows/actions.lock` checker and updater.
 *   Verifies workflow coverage and cryptographic commit pins offline in
 *   `--check` mode, and invokes the pinned `gh-actions-lock` updater in
 *   `--write` mode before re-verifying.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import {
  canonicalizeActionRef,
  parseActionsLockPinnedRefs,
} from '../../packages/check/codify/workflows-actions-lock.mts'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

export const DEFAULT_WORKFLOWS_DIR = '.github/workflows'
export const DEFAULT_LOCK_REL = '.github/workflows/actions.lock'

export const ACTIONS_LOCK_STATES = Object.freeze({
  INIT: 'init',
  CHECKING: 'checking',
  UPDATING: 'updating',
  VERIFYING: 'verifying',
  CLEAN: 'clean',
  STALE: 'stale',
  FAILED: 'failed',
} as const)

export type ActionsLockState =
  (typeof ACTIONS_LOCK_STATES)[keyof typeof ACTIONS_LOCK_STATES]

export const ACTIONS_LOCK_TRANSITIONS: Readonly<
  Record<ActionsLockState, readonly ActionsLockState[]>
> = Object.freeze({
  init: ['checking', 'updating'],
  checking: ['clean', 'stale', 'failed'],
  updating: ['verifying', 'failed'],
  verifying: ['clean', 'stale', 'failed'],
  clean: [],
  stale: [],
  failed: [],
})

export interface ActionsLockIssue {
  readonly workflow: string
  readonly rule:
    | 'missing-lockfile'
    | 'unlisted-workflow'
    | 'orphan-workflow'
    | 'unlocked-action-ref'
  readonly action?: string
  readonly message: string
}

export interface ActionsLockReport {
  readonly ok: boolean
  readonly mode: 'check' | 'write'
  readonly state: ActionsLockState
  readonly lockPath: string
  readonly checkedWorkflows: number
  readonly issues: readonly ActionsLockIssue[]
  readonly error?: string
}

export interface ActionsLockDeps {
  readonly runUpdater?: (rootDir: string) => { status: number; stderr: string }
}

const USES_RE = /^\s*(?:-\s*)?uses\s*:\s*['"]?([^'"#\s]+)['"]?/u
const FULL_SHA_RE = /^[a-f0-9]{40}$/u

function collectThirdPartyTagRefs(yamlText: string): string[] {
  const refs: string[] = []
  for (const line of yamlText.split('\n')) {
    if (line.trimStart().startsWith('#')) {
      continue
    }
    const match = USES_RE.exec(line)
    const target = match?.[1]
    if (!target || target.startsWith('./') || target.startsWith('docker://')) {
      continue
    }
    const atIdx = target.lastIndexOf('@')
    const ref = atIdx >= 0 ? target.slice(atIdx + 1) : ''
    if (FULL_SHA_RE.test(ref)) {
      continue
    }
    refs.push(target)
  }
  return refs
}

export function checkActionsLock(rootDir = REPO_ROOT): {
  checkedWorkflows: number
  issues: ActionsLockIssue[]
} {
  const workflowsAbs = path.resolve(rootDir, DEFAULT_WORKFLOWS_DIR)
  if (!existsSync(workflowsAbs)) {
    return { checkedWorkflows: 0, issues: [] }
  }
  const workflowFiles = readdirSync(workflowsAbs)
    .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
    .toSorted()
    .map(name => `${DEFAULT_WORKFLOWS_DIR}/${name}`)

  const lockAbs = path.resolve(rootDir, DEFAULT_LOCK_REL)
  if (!existsSync(lockAbs)) {
    return {
      checkedWorkflows: workflowFiles.length,
      issues: [
        {
          workflow: DEFAULT_LOCK_REL,
          rule: 'missing-lockfile',
          message: `Missing ${DEFAULT_LOCK_REL}; run node scripts/github/actions-lock.mts --write.`,
        },
      ],
    }
  }

  const lockText = readFileSync(lockAbs, 'utf8')
  const pinnedByWorkflow = parseActionsLockPinnedRefs(lockText)
  const issues: ActionsLockIssue[] = []
  const workflowSet = new Set(workflowFiles)

  for (const lockedWf of pinnedByWorkflow.keys()) {
    if (!workflowSet.has(lockedWf)) {
      issues.push({
        workflow: lockedWf,
        rule: 'orphan-workflow',
        message: `Lockfile lists removed workflow "${lockedWf}".`,
      })
    }
  }

  for (const relWf of workflowFiles) {
    const pinned = pinnedByWorkflow.get(relWf)
    if (!pinned) {
      issues.push({
        workflow: relWf,
        rule: 'unlisted-workflow',
        message: `Workflow "${relWf}" is missing from ${DEFAULT_LOCK_REL}.`,
      })
      continue
    }
    const refs = collectThirdPartyTagRefs(
      readFileSync(path.resolve(rootDir, relWf), 'utf8'),
    )
    for (const rawRef of refs) {
      const canonical = canonicalizeActionRef(rawRef)
      if (!canonical || !pinned.has(canonical.key)) {
        issues.push({
          workflow: relWf,
          rule: 'unlocked-action-ref',
          action: rawRef,
          message: `Action "${rawRef}" in ${relWf} is not covered by a valid commit pin in ${DEFAULT_LOCK_REL}.`,
        })
      }
    }
  }

  return { checkedWorkflows: workflowFiles.length, issues }
}

export function resolveUpdaterCommand(rootDir: string): {
  readonly bin: string
  readonly args: readonly string[]
} {
  const vowenGenScript = path.resolve(
    rootDir,
    '.vowen/scripts/workflow/actions-lock/gen.mts',
  )
  if (existsSync(vowenGenScript)) {
    return { bin: process.execPath, args: [vowenGenScript] }
  }
  return {
    bin: 'gh',
    args: ['actions-lock', '--no-narrow', '--no-interactive'],
  }
}

function defaultRunUpdater(rootDir: string): {
  status: number
  stderr: string
} {
  const cmd = resolveUpdaterCommand(rootDir)
  const res = spawnSync(cmd.bin, [...cmd.args], {
    cwd: rootDir,
    encoding: 'utf8',
  })
  return { status: res.status ?? 1, stderr: res.stderr ?? '' }
}

export function runActionsLock(
  options: { rootDir?: string; write?: boolean } = {},
  deps: ActionsLockDeps = {},
): ActionsLockReport {
  const rootDir = options.rootDir ?? REPO_ROOT
  const mode = options.write ? 'write' : 'check'
  const fsm = createStateMachine(
    ACTIONS_LOCK_STATES.INIT,
    ACTIONS_LOCK_TRANSITIONS,
  )

  if (mode === 'write') {
    fsm.transition(ACTIONS_LOCK_STATES.UPDATING)
    const runUpdater = deps.runUpdater ?? defaultRunUpdater
    const updated = runUpdater(rootDir)
    if (updated.status !== 0) {
      fsm.transition(ACTIONS_LOCK_STATES.FAILED)
      return {
        ok: false,
        mode,
        state: fsm.current(),
        lockPath: DEFAULT_LOCK_REL,
        checkedWorkflows: 0,
        issues: [],
        error:
          updated.stderr.trim() ||
          `actions-lock updater exited with status ${updated.status}.`,
      }
    }
    fsm.transition(ACTIONS_LOCK_STATES.VERIFYING)
  } else {
    fsm.transition(ACTIONS_LOCK_STATES.CHECKING)
  }

  const { checkedWorkflows, issues } = checkActionsLock(rootDir)
  fsm.transition(
    issues.length === 0 ? ACTIONS_LOCK_STATES.CLEAN : ACTIONS_LOCK_STATES.STALE,
  )

  return {
    ok: issues.length === 0,
    mode,
    state: fsm.current(),
    lockPath: DEFAULT_LOCK_REL,
    checkedWorkflows,
    issues,
  }
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
  deps?: ActionsLockDeps,
): number {
  const write = argv.includes('--write')
  const json = argv.includes('--json')
  const report = runActionsLock({ rootDir, write }, deps)

  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else if (report.ok) {
    console.log(
      `[actions-lock] ${report.state}: ${report.lockPath} covers ${report.checkedWorkflows} workflow(s).`,
    )
  } else if (report.error) {
    console.error(`[actions-lock] failed: ${report.error}`)
  } else {
    for (const issue of report.issues) {
      console.error(`FAIL [${issue.rule}] ${issue.workflow}: ${issue.message}`)
    }
  }
  return report.ok ? 0 : 1
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Deterministically check or update .github/workflows/actions.lock against repository workflows',
  help: 'Usage: node scripts/github/actions-lock.mts [--check|--write] [--json]',
  json: 'native',
  intents: [
    'check github actions lockfile',
    'update github actions lockfile',
    'verify actions.lock',
  ],
  replaces: ['gh actions-lock'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
