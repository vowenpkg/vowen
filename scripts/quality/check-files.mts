#!/usr/bin/env node
/**
 * @file Targeted file `oxlint --deny-warnings` and `oxfmt --check` (or `--fix`)
 *   runner for explicit file paths or git-changed files.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

export const CHECK_FILES_STATES = Object.freeze({
  INIT: 'init',
  RESOLVING: 'resolving',
  EMPTY: 'empty',
  FORMATTING: 'formatting',
  LINTING: 'linting',
  PASSED: 'passed',
  FAILED: 'failed',
} as const)

export type CheckFilesState =
  (typeof CHECK_FILES_STATES)[keyof typeof CHECK_FILES_STATES]

export const CHECK_FILES_TRANSITIONS: Readonly<
  Record<CheckFilesState, readonly CheckFilesState[]>
> = Object.freeze({
  init: ['resolving'],
  resolving: ['empty', 'formatting', 'linting', 'failed'],
  empty: [],
  formatting: ['linting', 'passed', 'failed'],
  linting: ['formatting', 'passed', 'failed'],
  passed: [],
  failed: [],
})

const LINT_EXT_RE = /\.[cm]?[jt]sx?$/u
const FMT_EXT_RE = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|css|html)$/u
const GENERATED_FILE_RE = /\.generated\.[^./]+$/u

export interface ToolRunOutput {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export interface CheckFilesDeps {
  readonly run: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => ToolRunOutput
  readonly fileExists?: (absPath: string) => boolean
}

export interface CheckFilesReport {
  readonly ok: boolean
  readonly state: CheckFilesState
  readonly fix: boolean
  readonly files: readonly string[]
  readonly formatFiles: readonly string[]
  readonly lintFiles: readonly string[]
  readonly missingFiles?: readonly string[]
  readonly formatStatus?: number
  readonly lintStatus?: number
  readonly output?: string
}

function defaultRun(
  cmd: string,
  args: readonly string[],
  cwd: string,
): ToolRunOutput {
  const res = spawnSync(cmd, [...args], { cwd, encoding: 'utf8' })
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

export function discoverChangedFiles(
  rootDir: string,
  run: CheckFilesDeps['run'] = defaultRun,
): string[] {
  const res = run('git', ['status', '--porcelain', '-uall'], rootDir)
  if (res.status !== 0) {
    return []
  }
  const files: string[] = []
  for (const line of res.stdout.split('\n')) {
    if (line.length < 4) {
      continue
    }
    const status = line.slice(0, 2)
    if (status.includes('D')) {
      continue
    }
    const rawPath = line.slice(3).trim()
    const target = rawPath.includes(' -> ')
      ? rawPath.split(' -> ').pop()!.trim()
      : rawPath
    const cleaned = target.replace(/^"(.*)"$/u, '$1')
    if (cleaned) {
      files.push(cleaned)
    }
  }
  return [...new Set(files)].toSorted()
}

function resolveToolConfig(
  rootDir: string,
  rootFile: string,
  dotConfigFile: string,
  fileExists: (absPath: string) => boolean,
): string | undefined {
  const primary = path.resolve(rootDir, rootFile)
  if (fileExists(primary)) {
    return primary
  }
  const fallback = path.resolve(rootDir, dotConfigFile)
  return fileExists(fallback) ? fallback : undefined
}

function runFormatStep(
  rootDir: string,
  formatFiles: readonly string[],
  fix: boolean,
  fileExists: (absPath: string) => boolean,
  run: CheckFilesDeps['run'],
): ToolRunOutput {
  const oxfmtBin = path.resolve(rootDir, 'node_modules/.bin/oxfmt')
  const fmtConfig = resolveToolConfig(
    rootDir,
    '.oxfmtrc.json',
    '.config/oxfmtrc.json',
    fileExists,
  )
  const fmtArgs = [
    ...(fmtConfig ? ['--config', fmtConfig] : []),
    ...(fix ? ['--write'] : ['--check']),
    ...formatFiles,
  ]
  return run(oxfmtBin, fmtArgs, rootDir)
}

function runLintStep(
  rootDir: string,
  lintFiles: readonly string[],
  fix: boolean,
  fileExists: (absPath: string) => boolean,
  run: CheckFilesDeps['run'],
): ToolRunOutput {
  const oxlintBin = path.resolve(rootDir, 'node_modules/.bin/oxlint')
  const lintConfig = resolveToolConfig(
    rootDir,
    '.oxlintrc.json',
    '.config/oxlintrc.json',
    fileExists,
  )
  const lintArgs = [
    ...(lintConfig ? ['--config', lintConfig] : []),
    '--deny-warnings',
    ...(fix ? ['--fix'] : []),
    ...lintFiles,
  ]
  return run(oxlintBin, lintArgs, rootDir)
}

function appendOutput(outputs: string[], res: ToolRunOutput): void {
  const combined = `${res.stdout}${res.stderr}`.trim()
  if (combined) {
    outputs.push(combined)
  }
}

function resolveTargetFiles(
  rootDir: string,
  explicitFiles: readonly string[] | undefined,
  fileExists: (absPath: string) => boolean,
  run: CheckFilesDeps['run'],
): {
  existing: string[]
  missing: string[]
  formatFiles: string[]
  lintFiles: string[]
} {
  const hasExplicit = Boolean(explicitFiles && explicitFiles.length > 0)
  const candidates = hasExplicit
    ? [...new Set(explicitFiles)]
    : discoverChangedFiles(rootDir, run).filter(
        rel => !GENERATED_FILE_RE.test(rel),
      )
  const existing: string[] = []
  const missing: string[] = []
  for (const rel of candidates) {
    if (fileExists(path.resolve(rootDir, rel))) {
      existing.push(rel)
    } else if (hasExplicit) {
      missing.push(rel)
    }
  }
  return {
    existing,
    missing,
    formatFiles: existing.filter(rel => FMT_EXT_RE.test(rel)),
    lintFiles: existing.filter(rel => LINT_EXT_RE.test(rel)),
  }
}

function buildFinalReport(params: {
  ok: boolean
  state: CheckFilesState
  fix: boolean
  files: readonly string[]
  formatFiles: readonly string[]
  lintFiles: readonly string[]
  missingFiles?: readonly string[] | undefined
  formatStatus?: number | undefined
  lintStatus?: number | undefined
  outputs: readonly string[]
}): CheckFilesReport {
  const output = params.outputs.join('\n')
  return {
    ok: params.ok,
    state: params.state,
    fix: params.fix,
    files: params.files,
    formatFiles: params.formatFiles,
    lintFiles: params.lintFiles,
    ...(params.missingFiles && params.missingFiles.length > 0
      ? { missingFiles: params.missingFiles }
      : {}),
    ...(params.formatStatus === undefined
      ? {}
      : { formatStatus: params.formatStatus }),
    ...(params.lintStatus === undefined
      ? {}
      : { lintStatus: params.lintStatus }),
    ...(output ? { output } : {}),
  }
}

function executeTools(params: {
  rootDir: string
  fix: boolean
  formatFiles: readonly string[]
  lintFiles: readonly string[]
  fileExists: (absPath: string) => boolean
  run: CheckFilesDeps['run']
  fsm: ReturnType<typeof createStateMachine<CheckFilesState>>
}): {
  formatStatus?: number | undefined
  lintStatus?: number | undefined
  outputs: string[]
} {
  const { rootDir, fix, formatFiles, lintFiles, fileExists, run, fsm } = params
  const outputs: string[] = []
  let formatStatus: number | undefined
  let lintStatus: number | undefined

  const runLint = (): number | undefined => {
    if (lintFiles.length === 0) {
      return undefined
    }
    fsm.transition(CHECK_FILES_STATES.LINTING)
    const res = runLintStep(rootDir, lintFiles, fix, fileExists, run)
    appendOutput(outputs, res)
    return res.status
  }
  const runFmt = (): number | undefined => {
    if (formatFiles.length === 0) {
      return undefined
    }
    fsm.transition(CHECK_FILES_STATES.FORMATTING)
    const res = runFormatStep(rootDir, formatFiles, fix, fileExists, run)
    appendOutput(outputs, res)
    return res.status
  }

  if (fix) {
    // Lint-fix before formatting so AST rewrites are formatted cleanly.
    lintStatus = runLint()
    formatStatus = runFmt()
  } else {
    formatStatus = runFmt()
    if ((formatStatus ?? 0) === 0) {
      lintStatus = runLint()
    }
  }
  return { formatStatus, lintStatus, outputs }
}

export function runCheckFiles(
  options: {
    rootDir?: string
    files?: readonly string[]
    fix?: boolean
  } = {},
  deps: CheckFilesDeps = { run: defaultRun },
): CheckFilesReport {
  const rootDir = options.rootDir ?? REPO_ROOT
  const fix = Boolean(options.fix)
  const fileExists = deps.fileExists ?? existsSync
  const fsm = createStateMachine(
    CHECK_FILES_STATES.INIT,
    CHECK_FILES_TRANSITIONS,
  )
  fsm.transition(CHECK_FILES_STATES.RESOLVING)

  const { existing, missing, formatFiles, lintFiles } = resolveTargetFiles(
    rootDir,
    options.files,
    fileExists,
    deps.run,
  )
  if (missing.length > 0) {
    fsm.transition(CHECK_FILES_STATES.FAILED)
    return buildFinalReport({
      ok: false,
      state: fsm.current(),
      fix,
      files: existing,
      formatFiles,
      lintFiles,
      missingFiles: missing,
      outputs: [`Missing file(s): ${missing.join(', ')}`],
    })
  }
  if (formatFiles.length === 0 && lintFiles.length === 0) {
    fsm.transition(CHECK_FILES_STATES.EMPTY)
    return buildFinalReport({
      ok: true,
      state: fsm.current(),
      fix,
      files: existing,
      formatFiles,
      lintFiles,
      outputs: [],
    })
  }

  const { formatStatus, lintStatus, outputs } = executeTools({
    rootDir,
    fix,
    formatFiles,
    lintFiles,
    fileExists,
    run: deps.run,
    fsm,
  })
  const ok = (formatStatus ?? 0) === 0 && (lintStatus ?? 0) === 0
  fsm.transition(ok ? CHECK_FILES_STATES.PASSED : CHECK_FILES_STATES.FAILED)
  return buildFinalReport({
    ok,
    state: fsm.current(),
    fix,
    files: existing,
    formatFiles,
    lintFiles,
    formatStatus,
    lintStatus,
    outputs,
  })
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
  deps?: CheckFilesDeps,
): number {
  const fix = argv.includes('--fix')
  const json = argv.includes('--json')
  const files = argv.filter(arg => !arg.startsWith('-'))
  const report = runCheckFiles({ rootDir, files, fix }, deps)

  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else if (report.state === CHECK_FILES_STATES.EMPTY) {
    console.log('[check-files] no matching files to format or lint.')
  } else {
    if (report.output) {
      console.log(report.output)
    }
    console.log(
      `[check-files] ${report.state} (${report.formatFiles.length} formatted/checked, ${report.lintFiles.length} linted)`,
    )
  }
  return report.ok ? 0 : 1
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Run targeted oxlint --deny-warnings and oxfmt --check (or --fix) on specific or changed files',
  help: 'Usage: node scripts/quality/check-files.mts [files...] [--fix] [--json]',
  json: 'native',
  intents: [
    'format and lint changed files only',
    'lint and format specific files',
    'check changed files',
  ],
  replaces: ['oxlint', 'oxfmt'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
