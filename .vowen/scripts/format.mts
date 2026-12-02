/**
 * @file Canonical formatter for socket-* repos — the `format` / `format:check`
 *   package.json scripts route through here. Runs oxfmt over the working tree
 *   or the file paths you pass, WITH the vowen `--ignore-path`, so it formats
 *   exactly the set the lint gate checks and never the whole tree raw. Why this
 *   script exists instead of an inline `oxfmt … .`: a bare `oxfmt --write .`
 *   omits `--ignore-path` and reformats `.claude/`, the `.agents/` mirror,
 *   vendored trees, and markdown that markdownlint owns — hundreds of files the
 *   gate never checks. The argv (including the non-negotiable `--ignore-path`)
 *   is built by `buildOxfmtArgs` in `_shared/format-scope.mts`, shared with
 *   `lint.mts`. Usage: `node .vowen/scripts/format.mts` writes; `--check`
 *   verifies; trailing paths scope the run to those files; `--staged` /
 *   `--modified` scope it to exactly the staged (pre-commit) /
 *   working-tree-vs-HEAD delta, so a format lane touches only what is being
 *   committed and never the whole tree.
 */

// prefer-async-spawn: sync-required — top-level CLI runner, single oxfmt gate.
import { getScriptArgs, writeScriptStdout } from './process/script-output.mts'
import { spawnSync } from './process/child-process.mts'
import process from 'node:process'
import { text } from 'node:stream/consumers'
import type { Readable } from 'node:stream'
import { isAgent } from './env/agents.mts'

import {
  buildOxfmtArgs,
  buildOxfmtPayloadArgs,
  filterFormatIgnored,
  getModifiedFiles,
  getStagedFiles,
  pickConfig,
} from './lint/format-scope.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'
import { nodeModulesBinPath } from './paths.mts'
import { isWin32 } from './constants/platform.mts'

// oxfmt is spawned from `node_modules/.bin` rather than through `pnpm exec`,
// which would add package-manager startup and proxy wrapping to a formatter
// run whose work is milliseconds.
const OXFMT_BIN = nodeModulesBinPath('oxfmt')
const MAX_FORMAT_PASSES = 5
const MIN_STDIN_MAX_BUFFER = 2 * 1024 * 1024
const MAX_STDIN_MAX_BUFFER = 64 * 1024 * 1024

function stdinFormatMaxBuffer(content: string): number {
  // Generated bundles can exceed Node's 1 MiB spawnSync default. Scale the
  // allowance to the input while keeping a hard cap for malformed callers.
  return Math.min(
    MAX_STDIN_MAX_BUFFER,
    Math.max(MIN_STDIN_MAX_BUFFER, Buffer.byteLength(content, 'utf8') * 2),
  )
}

function reportStdinFormatterError(error: unknown): void {
  if (!error) {
    return
  }
  const detail =
    typeof error === 'object' && error !== null
      ? Reflect.get(error, 'message')
      : undefined
  process.stderr.write(
    `oxfmt stdin subprocess failed: ${typeof detail === 'string' ? detail : String(error)}\n`,
  )
}

export async function readFormatterInput(
  stream: Readable,
  byteLength: number | undefined,
): Promise<string> {
  if (byteLength === undefined) {
    return await text(stream)
  }
  if (
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0 ||
    byteLength > 64 * 1024 * 1024
  ) {
    throw new Error('Formatter stdin byte length must be within 0..67108864.')
  }
  if (byteLength === 0) {
    return ''
  }
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    received += bytes.length
    if (received > byteLength) {
      throw new Error('Formatter stdin exceeded its declared byte length.')
    }
    chunks.push(bytes)
    if (received === byteLength) {
      return Buffer.concat(chunks).toString('utf8')
    }
  }
  throw new Error(
    `Formatter stdin ended at ${received} of ${byteLength} bytes.`,
  )
}

// On Windows, a `node_modules/.bin` entry is a .cmd shim Node refuses to exec
// directly via spawnSync (CVE-2024-27980 hardening); the shell wrapper resolves
// it. On POSIX we keep direct invocation so no shell-quoting surface is
// introduced.
const useShell = isWin32()

// The decision `main` reduces argv down to before it ever spawns oxfmt —
// pure + exported so a test drives every argv shape without a subprocess.
export type FormatPlan =
  | {
      kind: 'run'
      args: string[]
      // Whether this run is a --check (verify only) pass. main() uses it to skip
      // the convergence loop, which only applies to --write.
      check: boolean
      // The files this run targets, so main() can rebuild the args for the
      // convergence-loop verification --check without re-deriving them.
      files: readonly string[]
      // True when no explicit or Git-derived scope narrowed the run, so it is
      // formatting the whole tree. Only then does the template code-payload
      // pass run: a narrowed scope already carries payload files by path,
      // because filterFormatIgnored keeps the vowen canon gated.
      wholeTree: boolean
    }
  | { kind: 'skip' }
  | { kind: 'stdin'; args: string[] }

/**
 * Turn CLI argv into the oxfmt invocation plan `main` executes. `options`
 * lets a test inject the staged/modified file listers instead of shelling out
 * to git.
 */
export function resolveFormatPlan(
  argv: readonly string[],
  options?:
    | {
        filterFormatIgnored?:
          | ((files: readonly string[]) => string[])
          | undefined
        getModifiedFiles?: (() => string[]) | undefined
        getStagedFiles?: (() => string[]) | undefined
      }
    | undefined,
): FormatPlan {
  const opts = { __proto__: null, ...options } as {
    filterFormatIgnored?: ((files: readonly string[]) => string[]) | undefined
    getModifiedFiles?: (() => string[]) | undefined
    getStagedFiles?: (() => string[]) | undefined
  }
  const listStaged = opts.getStagedFiles ?? getStagedFiles
  const listModified = opts.getModifiedFiles ?? getModifiedFiles
  const filterIgnored = opts.filterFormatIgnored ?? filterFormatIgnored

  const check = argv.includes('--check')

  // Pipe mode: format stdin → stdout with the vowen config. Generators that
  // format an in-memory string (sync-oxlint-rules) route through here so no
  // script ever invokes a bare oxfmt binary. The filename only selects the
  // parser (.mts vs .json); nothing is read from disk.
  const stdinArg = argv.find(arg => arg.startsWith('--stdin-filepath='))
  if (stdinArg) {
    return {
      kind: 'stdin',
      args: ['-c', pickConfig('oxfmtrc.json'), stdinArg],
    }
  }

  let files = argv.filter(arg => !arg.startsWith('--'))
  const hasExplicitFiles = files.length > 0
  const hasGitScope = argv.includes('--staged') || argv.includes('--modified')
  if (hasGitScope) {
    files = argv.includes('--staged') ? listStaged() : listModified()
  }
  files = filterIgnored(files)
  // Nothing in an explicit or Git-derived scope — do NOT fall through to a
  // whole-tree format (an empty file list defaults to `.`). Pre-filter explicit
  // paths because oxfmt does not apply --ignore-path to argv-named files.
  if ((hasExplicitFiles || hasGitScope) && !files.length) {
    return { kind: 'skip' }
  }
  return {
    kind: 'run',
    args: buildOxfmtArgs({ check, files }),
    check,
    files,
    wholeTree: !hasExplicitFiles && !hasGitScope,
  }
}

function runOxfmtOnce(args: readonly string[]): number {
  const quiet = isAgent() && !process.argv.includes('--verbose')
  const res = spawnSync(OXFMT_BIN, [...args], {
    shell: useShell,
    stdio: quiet ? 'pipe' : 'inherit',
  })
  if (quiet) {
    if (res.stderr) {
      process.stderr.write(res.stderr)
    }
    if (res.status !== 0 && res.stdout) {
      writeScriptStdout(res.stdout)
    }
    if (res.error) {
      process.stderr.write(`${res.error.message}\n`)
    }
  }
  return res.status ?? 1
}

/**
 * Run `--write`, verify with `--check`, repeat until the check passes.
 *
 * Oxfmt --write is non-idempotent on some JSDoc comments: a `- ` list-item
 * marker lands at a line start only after the first rewrap, so a second pass
 * inserts a paragraph break the first did not (oxc-project/oxc#25825). Looping
 * here means one `pnpm run format` produces output the gate accepts.
 */
function runOxfmtConverging(
  writeArgs: readonly string[],
  checkArgs: readonly string[],
): number {
  for (let pass = 1; pass <= MAX_FORMAT_PASSES; pass += 1) {
    const writeStatus = runOxfmtOnce(writeArgs)
    if (writeStatus !== 0) {
      return writeStatus
    }
    const checkRes = spawnSync(OXFMT_BIN, [...checkArgs], {
      shell: useShell,
      stdio: 'pipe',
    })
    if ((checkRes.status ?? 1) === 0) {
      return 0
    }
  }
  process.stderr.write(
    'oxfmt --write did not converge after 5 passes. See https://github.com/oxc-project/oxc/issues/25825\n',
  )
  return 1
}

export async function main(): Promise<void> {
  const argv = getScriptArgs()
  const plan = resolveFormatPlan(argv)

  if (plan.kind === 'skip') {
    return
  }

  if (plan.kind === 'stdin') {
    const byteLengthArg = argv.find(arg =>
      arg.startsWith('--stdin-byte-length='),
    )
    const byteLength = byteLengthArg
      ? Number(byteLengthArg.slice('--stdin-byte-length='.length))
      : undefined
    let content = await readFormatterInput(process.stdin, byteLength)
    for (let pass = 1; pass <= MAX_FORMAT_PASSES; pass += 1) {
      const result = spawnSync(OXFMT_BIN, plan.args, {
        env: process.env,
        shell: useShell,
        encoding: 'utf8',
        input: content,
        maxBuffer: stdinFormatMaxBuffer(content),
        stdio: ['pipe', 'pipe', 'inherit'],
        trim: false,
      })
      const status = result.status ?? 1
      reportStdinFormatterError(result.error)
      if (status !== 0) {
        process.exitCode = status
        return
      }
      if (result.stdout === content) {
        writeScriptStdout(content)
        process.exitCode = 0
        return
      }
      content = result.stdout
    }
    process.stderr.write(
      `oxfmt stdin did not converge after ${MAX_FORMAT_PASSES} passes.\n`,
    )
    process.exitCode = 1
    return
  }

  const isCheck = plan.check
  // The template code-payload pass, whole-tree scope only. The canonical
  // `--ignore-path` shadows `template/base/universal/**`, so a whole-tree run skipped the
  // sync's own sources while a staged or explicit scope formatted them —
  // the same six files reported clean by one scope and unformatted by the
  // other, which loops a commit. This pass closes that gap.
  const payloadArgs = plan.wholeTree
    ? buildOxfmtPayloadArgs({ check: isCheck })
    : undefined

  if (isCheck) {
    const status = runOxfmtOnce(plan.args)
    const payloadStatus = payloadArgs ? runOxfmtOnce(payloadArgs) : 0
    process.exitCode = status === 0 ? payloadStatus : status
    return
  }
  const status = runOxfmtConverging(
    plan.args,
    buildOxfmtArgs({ check: true, files: plan.files }),
  )
  if (status !== 0) {
    process.exitCode = status
    return
  }
  if (!payloadArgs) {
    process.exitCode = 0
    return
  }
  process.exitCode = runOxfmtConverging(
    payloadArgs,
    buildOxfmtPayloadArgs({ check: true })!,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'format the working tree or the named files with oxfmt under the vowen ignore rules',
  help: `Usage: node .vowen/scripts/format.mts [flags] [<file> ...]

  Agent sessions suppress routine output; --verbose restores it.
  Diagnostics and formatted stdin remain visible.
  --check                    verify only; write nothing
  --staged                   scope to staged files
  --modified                 scope to working-tree-vs-HEAD files
  --stdin-filepath=<name>    format stdin to stdout; the name selects the parser
  <file> ...                 format exactly these files`,
  json: 'result',
  intents: [
    'format files with oxfmt',
    'check code formatting',
    'format working tree',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
