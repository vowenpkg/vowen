#!/usr/bin/env node
/**
 * @file Run `pnpm test` across the current Node.js runtime and the pinned
 *   `.node-version` runtime via `mise exec` with `--dry-run` and `--json`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

export const MATRIX_STATES = Object.freeze({
  INIT: 'init',
  PLANNING: 'planning',
  DRY_RUN: 'dry-run',
  RUNNING: 'running',
  PASSED: 'passed',
  FAILED: 'failed',
} as const)

export type MatrixState = (typeof MATRIX_STATES)[keyof typeof MATRIX_STATES]

export const MATRIX_TRANSITIONS: Readonly<
  Record<MatrixState, readonly MatrixState[]>
> = Object.freeze({
  init: ['planning'],
  planning: ['dry-run', 'running'],
  'dry-run': [],
  running: ['passed', 'failed'],
  passed: [],
  failed: [],
})

export interface MatrixTarget {
  readonly label: 'current' | 'node-version'
  readonly nodeVersion: string
  readonly command: readonly string[]
  readonly deduplicated: boolean
}

export interface MatrixTargetOutcome extends MatrixTarget {
  readonly status: number | null
  readonly ok: boolean
  readonly durationMs: number
}

export interface MatrixReport {
  readonly ok: boolean
  readonly state: MatrixState
  readonly dryRun: boolean
  readonly currentNode: string
  readonly pinnedNode: string | null
  readonly targets: readonly MatrixTargetOutcome[]
}

export interface MatrixDeps {
  readonly currentNode?: string
  readonly readNodeVersion?: (rootDir: string) => string | null
  readonly exec?: (cmd: string, args: readonly string[], cwd: string) => number
}

function defaultReadNodeVersion(rootDir: string): string | null {
  const versionPath = path.resolve(rootDir, '.node-version')
  if (!existsSync(versionPath)) {
    return null
  }
  const text = readFileSync(versionPath, 'utf8').trim()
  return text || null
}

function defaultExec(
  cmd: string,
  args: readonly string[],
  cwd: string,
  json = false,
): number {
  const res = spawnSync(cmd, [...args], {
    cwd,
    stdio: json ? ['inherit', 'pipe', 'inherit'] : 'inherit',
  })
  return res.status ?? 1
}

function normalizeNodeVersion(version: string): string {
  return version.trim().replace(/^v/u, '')
}

export function buildMatrixPlan(
  currentNode: string,
  pinnedNode: string | null,
): MatrixTarget[] {
  const normCurrent = normalizeNodeVersion(currentNode)
  const targets: MatrixTarget[] = [
    {
      label: 'current',
      nodeVersion: normCurrent,
      command: ['pnpm', 'test'],
      deduplicated: false,
    },
  ]
  if (pinnedNode) {
    const normPinned = normalizeNodeVersion(pinnedNode)
    const same = normPinned === normCurrent
    targets.push({
      label: 'node-version',
      nodeVersion: normPinned,
      command: ['mise', 'exec', `node@${normPinned}`, '--', 'pnpm', 'test'],
      deduplicated: same,
    })
  }
  return targets
}

export function runTestMatrix(
  options: { rootDir?: string; dryRun?: boolean; json?: boolean } = {},
  deps: MatrixDeps = {},
): MatrixReport {
  const rootDir = options.rootDir ?? REPO_ROOT
  const dryRun = Boolean(options.dryRun)
  const json = Boolean(options.json)
  const currentNode = normalizeNodeVersion(deps.currentNode ?? process.version)
  const pinnedNode = (deps.readNodeVersion ?? defaultReadNodeVersion)(rootDir)
  const exec =
    deps.exec ??
    ((cmd: string, args: readonly string[], cwd: string) =>
      defaultExec(cmd, args, cwd, json))

  const fsm = createStateMachine(MATRIX_STATES.INIT, MATRIX_TRANSITIONS)
  fsm.transition(MATRIX_STATES.PLANNING)
  const plan = buildMatrixPlan(currentNode, pinnedNode)

  if (dryRun) {
    fsm.transition(MATRIX_STATES.DRY_RUN)
    return {
      ok: true,
      state: fsm.current(),
      dryRun: true,
      currentNode,
      pinnedNode,
      targets: plan.map(target => ({
        ...target,
        status: null,
        ok: true,
        durationMs: 0,
      })),
    }
  }

  fsm.transition(MATRIX_STATES.RUNNING)
  const outcomes: MatrixTargetOutcome[] = []
  let allOk = true
  for (const target of plan) {
    if (target.deduplicated) {
      outcomes.push({ ...target, status: 0, ok: true, durationMs: 0 })
      continue
    }
    const started = performance.now()
    const [bin, ...args] = target.command
    const status = exec(bin!, args, rootDir)
    const durationMs = Math.round(performance.now() - started)
    const ok = status === 0
    if (!ok) {
      allOk = false
    }
    outcomes.push({ ...target, status, ok, durationMs })
  }

  fsm.transition(allOk ? MATRIX_STATES.PASSED : MATRIX_STATES.FAILED)
  return {
    ok: allOk,
    state: fsm.current(),
    dryRun: false,
    currentNode,
    pinnedNode,
    targets: outcomes,
  }
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
  deps?: MatrixDeps,
): number {
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')
  const report = runTestMatrix({ rootDir, dryRun, json }, deps)

  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    for (const target of report.targets) {
      const note = target.deduplicated
        ? 'deduplicated (matches current Node)'
        : dryRun
          ? `dry-run: ${target.command.join(' ')}`
          : `${target.ok ? 'PASS' : `FAIL (exit ${target.status})`} (${target.durationMs}ms)`
      console.log(
        `[run-matrix] ${target.label} (node@${target.nodeVersion}): ${note}`,
      )
    }
  }
  return report.ok ? 0 : 1
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Run pnpm test across the current Node runtime and .node-version via mise exec',
  help: 'Usage: node scripts/testing/run-matrix.mts [--dry-run] [--json]',
  json: 'native',
  intents: [
    'run tests across node versions',
    'run tests on multiple node versions',
    'run tests on both node versions',
    'run node test matrix',
    'test with mise node version',
  ],
  replaces: ['mise exec node@* -- pnpm test'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
