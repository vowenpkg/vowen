#!/usr/bin/env node
/**
 * Approve pending staged npm releases recorded in the local Vowen publish
 * journal (`.cache/vowen/npm-publish/journal.json`) using interactive TTY
 * stdio for 2FA/OTP approval.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export interface NpmApproveStageItem {
  readonly pkg: string
  readonly version: string
  readonly stageId: string
}

export interface NpmApproveOptions {
  readonly root?: string | undefined
  readonly dryRun?: boolean | undefined
}

export interface NpmApproveResult {
  readonly ok: boolean
  readonly verdict: 'approved' | 'dry-run' | 'nothing-to-approve'
  readonly dryRun: boolean
  readonly version?: string | undefined
  readonly journalPath: string
  readonly pending: readonly NpmApproveStageItem[]
  readonly approved: readonly NpmApproveStageItem[]
  readonly commands: ReadonlyArray<readonly string[]>
  readonly resumeCommand: string
}

export interface NpmApproveDeps {
  readonly readText?: ((filePath: string) => string) | undefined
  readonly fileExists?: ((filePath: string) => boolean) | undefined
  readonly runInteractive?:
    | ((cmd: string, args: readonly string[], cwd: string) => number)
    | undefined
}

export const SCRIPT_META = {
  describe:
    'Approve pending staged npm releases from .cache/vowen/npm-publish/journal.json with interactive 2FA stdio.',
  help: [
    'Usage: pnpm run npm:approve [--dry-run] [--json]',
    '',
    'Options:',
    '  --dry-run   Print planned pnpm stage approve commands without mutating',
    '  --json      Emit machine-readable JSON result',
    '  --describe  Print script description (combine with --json for metadata)',
    '  -h, --help  Show usage and options',
  ].join('\n'),
  category: 'release',
  tags: ['npm', 'approve', 'stage', 'publish', '2fa', 'journal'],
  examples: ['pnpm run npm:approve', 'pnpm run npm:approve --dry-run --json'],
  npmScript: 'npm:approve',
  json: 'native',
  intents: [
    'approve staged npm publish',
    'approve npm stages',
    'npm stage approve',
  ],
} as const

function readLocalPackageVersion(root = process.cwd()): string {
  try {
    const pkg = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ) as {
      version?: unknown
    }
    return typeof pkg.version === 'string' && pkg.version
      ? pkg.version
      : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function buildDescribePayload(entryPath = process.argv[1]) {
  return {
    name: entryPath ? basename(entryPath) : 'npm-approve.mts',
    version: readLocalPackageVersion(),
    description: SCRIPT_META.describe,
    category: SCRIPT_META.category,
    tags: [...SCRIPT_META.tags],
    npmScript: SCRIPT_META.npmScript,
    help: SCRIPT_META.help,
    examples: [...SCRIPT_META.examples],
    json: SCRIPT_META.json,
  }
}

function handleMetaArgs(
  argv: readonly string[],
  entryPath = process.argv[1],
): boolean {
  const args = argv[0] === '--' ? argv.slice(1) : argv
  const json = args.includes('--json')
  if (args.includes('--describe')) {
    const out = json
      ? JSON.stringify(buildDescribePayload(entryPath))
      : SCRIPT_META.describe
    process.stdout.write(`${out}\n`)
    return true
  }
  if (args.includes('-h') || args.includes('--help')) {
    const out = json
      ? JSON.stringify(buildDescribePayload(entryPath))
      : `${SCRIPT_META.describe}\n\n${SCRIPT_META.help}`
    process.stdout.write(`${out}\n`)
    return true
  }
  return false
}

export function journalPathFor(root = process.cwd()): string {
  return join(root, '.cache', 'vowen', 'npm-publish', 'journal.json')
}

function defaultRunInteractive(
  cmd: string,
  args: readonly string[],
  cwd: string,
): number {
  const res = spawnSync(cmd, [...args], { cwd, stdio: 'inherit' })
  if (res.error) {
    throw res.error
  }
  return res.status ?? 1
}

function readPendingJournalStages(
  journalPath: string,
  fileExists: (p: string) => boolean,
  readText: (p: string) => string,
): { version?: string; staged: NpmApproveStageItem[] } {
  if (!fileExists(journalPath)) {
    return { staged: [] }
  }
  const parsed = JSON.parse(readText(journalPath)) as {
    targetVersion?: unknown
    staged?: unknown
  }
  const version =
    typeof parsed.targetVersion === 'string' && parsed.targetVersion
      ? parsed.targetVersion
      : undefined
  const staged: NpmApproveStageItem[] = []
  if (Array.isArray(parsed.staged)) {
    for (const item of parsed.staged) {
      if (!item || typeof item !== 'object') {
        continue
      }
      const rec = item as Record<string, unknown>
      if (
        typeof rec.pkg === 'string' &&
        typeof rec.version === 'string' &&
        typeof rec.stageId === 'string' &&
        rec.pkg &&
        rec.version &&
        rec.stageId
      ) {
        staged.push({
          pkg: rec.pkg,
          version: rec.version,
          stageId: rec.stageId,
        })
      }
    }
  }
  return { ...(version ? { version } : {}), staged }
}

export function runNpmApprove(
  options: NpmApproveOptions = {},
  deps: NpmApproveDeps = {},
): NpmApproveResult {
  const root = options.root ?? process.cwd()
  const dryRun = Boolean(options.dryRun)
  const fileExists = deps.fileExists ?? existsSync
  const readText = deps.readText ?? (p => readFileSync(p, 'utf8'))
  const runInteractive = deps.runInteractive ?? defaultRunInteractive
  const journalPath = journalPathFor(root)
  const { version, staged } = readPendingJournalStages(
    journalPath,
    fileExists,
    readText,
  )
  const commands = staged.map(item => [
    'pnpm',
    'stage',
    'approve',
    item.stageId,
  ])

  if (staged.length === 0) {
    return {
      ok: true,
      verdict: 'nothing-to-approve',
      dryRun,
      ...(version ? { version } : {}),
      journalPath,
      pending: [],
      approved: [],
      commands: [],
      resumeCommand: 'pnpm run publish:npm',
    }
  }

  if (dryRun) {
    return {
      ok: true,
      verdict: 'dry-run',
      dryRun: true,
      ...(version ? { version } : {}),
      journalPath,
      pending: staged,
      approved: [],
      commands,
      resumeCommand: 'pnpm run publish:npm',
    }
  }

  const approved: NpmApproveStageItem[] = []
  for (const item of staged) {
    const status = runInteractive(
      'pnpm',
      ['stage', 'approve', item.stageId],
      root,
    )
    if (status !== 0) {
      throw new Error(
        `pnpm stage approve ${item.stageId} (${item.pkg}@${item.version}) exited with status ${status}.`,
      )
    }
    approved.push(item)
  }

  return {
    ok: true,
    verdict: 'approved',
    dryRun: false,
    ...(version ? { version } : {}),
    journalPath,
    pending: staged,
    approved,
    commands,
    resumeCommand: 'pnpm run publish:npm',
  }
}

export function main(argv = process.argv.slice(2)): number {
  if (handleMetaArgs(argv)) {
    return 0
  }
  const args = argv[0] === '--' ? argv.slice(1) : [...argv]
  const { values } = parseArgs({
    args,
    options: {
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  })

  try {
    const result = runNpmApprove({ dryRun: values['dry-run'] })

    if (values.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      return result.ok ? 0 : 1
    }

    if (result.verdict === 'nothing-to-approve') {
      console.log(`No pending staged packages found in ${result.journalPath}.`)
      return 0
    }
    if (result.verdict === 'dry-run') {
      console.log(
        `Dry-run npm:approve plan (${result.pending.length} pending stage(s)):`,
      )
      for (const item of result.pending) {
        console.log(
          `  - pnpm stage approve ${item.stageId}  # ${item.pkg}@${item.version}`,
        )
      }
      return 0
    }
    console.log(
      `Approved ${result.approved.length} staged package(s). Resume with: ${result.resumeCommand}`,
    )
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`,
      )
      return 1
    }
    throw error
  }
}

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  try {
    process.exitCode = main()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (process.argv.slice(2).includes('--json')) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`,
      )
    } else {
      console.error(message)
    }
    process.exitCode = 1
  }
}
