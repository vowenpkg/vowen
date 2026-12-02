/**
 * @file Keyless local AI bridge — the vowen-side wrapper for the `aiah` CLI
 *   from aiahpkg/aiah (https://github.com/aiahpkg/aiah/releases/tag/v0.2.2).
 *   aiah runs single-shot tasks against
 *   on-device backends — Gemini Nano through headless Chrome, a loopback
 *   llama-server, Apple FoundationModels, or its deterministic simulator —
 *   with no ANTHROPIC_API_KEY involved. The CLI's exit-code contract is the
 *   whole integration surface: 0 = success with a JSON result on stdout,
 *   69 = no backend available, which callers treat as a CLEAN SKIP, never a
 *   failure. That keeps every consumer fail-open by construction: a machine
 *   without Chrome, without a llama-server, without the CLI itself simply
 *   skips the assist.
 *   Scoped-rules doctrine: the assist is a PER-REPO opt-in via the
 *   `ai.localAssist` field of `.config/repo/vowen.json`, never a
 *   silent vowen-wide flip. The bridge admits summary, release-bump, and
 *   extract-then-decide tasks (classify-deps, weekly-update), singly or via
 *   `runAiahBatch` over one backend launch;
 *   code-repair legs stay bench-gated on a real-engine run and are NOT
 *   routed here.
 */

import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import net from 'node:net'

import { errorMessage } from '../errors/message.mts'
import { strictDelete } from '../fs/strict.mts'
import { spawn } from '../process/child-process.mts'
import { isSpawnError } from '../process/child-process.mts'
import { whichSync } from '../setup/security/lib/executable.mts'

import { loadVowenConfig } from '../paths.mts'

/**
 * The aiah CLI's clean-skip exit code — sysexits EX_UNAVAILABLE. A consumer
 * that sees it skips its AI leg and never fails the job.
 */
export const AIAH_SKIP_EXIT = 69

/**
 * The single-shot aiah subcommands this bridge admits: the summary class plus
 * the benched decision family (extract-then-decide with best-of-N and
 * constrained decoding, admitted as of aiah 0.2.2). The `patch` task exists
 * CLI-side but stays bench-gated behind a real llama-server engine run, so
 * it is deliberately not listed.
 */
export type AiahTask =
  | 'classify-deps'
  | 'commit-msg'
  | 'pricing'
  | 'release-bump'
  | 'summarize'
  | 'triage'
  | 'weekly-update'

/**
 * One aiah run's outcome. `skipped` covers every environment gap — no bin,
 * no backend — and is never an error; `failed` is a real model/task failure
 * the caller may log before falling back to its deterministic path.
 */
export type AiahRun =
  | { readonly outcome: 'ok'; readonly value: unknown }
  | { readonly outcome: 'skipped'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly reason: string }

/**
 * Resolve a runnable aiah binary: the `AIAH_BIN` env override when it
 * points at an existing file, else `aiah` on PATH. Returns undefined when
 * neither resolves — a machine without aiah installed skips the assist by
 * construction. Install `@aiah/node@0.2.2` (with `@aiah/core@0.2.2` and
 * `@aiah/browser@0.2.2`) from npm for a global `aiah`,
 * or set `AIAH_BIN` to a local build.
 */
export function resolveAiahBin(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const explicit = env['AIAH_BIN']
  if (explicit) {
    return existsSync(explicit) ? explicit : undefined
  }
  // whichSync returns string[] under its `all` option; single-hit mode here,
  // so anything non-string reads as absent.
  const found = whichSync('aiah', { nothrow: true })
  return typeof found === 'string' ? found : undefined
}

/**
 * The aiah llama-server's URL: AIAH_LLAMA_URL when it names a loopback HTTP
 * host, else the CLI's default. A non-loopback value reads as the default,
 * never the override - the same posture the aiah backend itself takes, so the
 * on-device seat can never become a way to send prompts off-machine.
 */
export function aiahServerUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const defaultUrl = 'http://127.0.0.1:8080'
  const candidate = env['AIAH_LLAMA_URL'] ?? defaultUrl
  return isAiahLoopbackUrl(candidate) ? candidate : defaultUrl
}

export function isAiahLoopbackUrl(candidate: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'http:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    isLoopbackHost(parsed.hostname)
  )
}

const loopbackAddresses = new net.BlockList()
loopbackAddresses.addSubnet('127.0.0.0', 8, 'ipv4')
loopbackAddresses.addAddress('::1', 'ipv6')
loopbackAddresses.addSubnet('::ffff:7f00:0', 104, 'ipv6')

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true
  }
  const family = net.isIP(host)
  return (
    (family === 4 || family === 6) &&
    loopbackAddresses.check(host, family === 4 ? 'ipv4' : 'ipv6')
  )
}

/**
 * Whether the aiah llama-server answers its models endpoint. Loopback only,
 * three quarters of a second: callers are statuslines and setup wizards,
 * which must never stall on a server that is not there.
 */
export function aiahServerAnswers(url: string): Promise<boolean> {
  if (!isAiahLoopbackUrl(url)) {
    return Promise.resolve(false)
  }
  const { get } = process.getBuiltinModule('node:http')
  return new Promise(resolve => {
    const req = get(`${url}/v1/models`, { timeout: 750 }, res => {
      res.resume()
      const status = res.statusCode ?? 0
      resolve(status >= 200 && status < 300)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

/**
 * Whether the repo at `repoRoot` opted into the keyless local assist via
 * `ai.localAssist: true` in `.config/repo/vowen.json`. Default
 * false — absence of the config, the block, or the field all read as
 * opted-out, so no repo gains an AI call it didn't ask for.
 */
export function localAssistEnabled(repoRoot: string): boolean {
  const loaded = loadVowenConfig(repoRoot)
  if (!loaded) {
    return false
  }
  const ai = loaded.value['ai']
  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) {
    return false
  }
  return (ai as Record<string, unknown>)['localAssist'] === true
}

/**
 * One aiah invocation's runtime knobs, shared by `spawnAiah` and `runAiah`.
 */
export interface RunAiahConfig {
  readonly bin: string
  readonly cwd: string
  readonly timeoutMs: number
}

/**
 * One raw aiah spawn's outcome: the stdout text on exit 0, else the mapped
 * skip/failure. `spawnAiah` layers single-JSON parsing on top; `runAiahBatch`
 * layers JSONL parsing.
 */
export type AiahSpawnRaw =
  | { readonly outcome: 'ok'; readonly stdout: string }
  | { readonly outcome: 'skipped'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly reason: string }

/**
 * Spawn one aiah invocation (`args[0]` is the subcommand) and map the CLI's
 * exit-code contract: an errno-style spawn failure or exit 69 reads as
 * `skipped`, any other non-zero exit as `failed`, exit 0 returns the raw
 * stdout. Appends `--timeout` from `timeoutMs` — the CLI's own per-prompt
 * budget — while `spawnBudgetMs` is the hard process backstop (wider than
 * the prompt budget so backend launch overhead never eats it and the CLI's
 * own timeout message wins the race). Never throws.
 */
export async function spawnAiahRaw(
  args: readonly string[],
  config: RunAiahConfig,
  spawnBudgetMs: number,
): Promise<AiahSpawnRaw> {
  const { bin, cwd, timeoutMs } = {
    __proto__: null,
    ...config,
  } as RunAiahConfig
  const task = args[0] ?? 'run'
  let code: number
  let stdout: string
  let stderr: string
  try {
    const r = await spawn(bin, [...args, '--timeout', String(timeoutMs)], {
      cwd,
      stdioString: true,
      timeout: spawnBudgetMs,
    })
    code = r.code
    stdout = typeof r.stdout === 'string' ? r.stdout : ''
    stderr = typeof r.stderr === 'string' ? r.stderr : ''
  } catch (e) {
    if (!isSpawnError(e)) {
      return { outcome: 'failed', reason: errorMessage(e) }
    }
    // An errno-style string code — EACCES, ENOENT — means the bin itself is
    // not runnable: an environment gap on par with a missing backend, so it
    // reads as a clean skip, never a model/task failure.
    if (typeof e.code === 'string') {
      return {
        outcome: 'skipped',
        reason: `aiah bin not runnable: ${e.code}`,
      }
    }
    code = e.code
    stdout = typeof e.stdout === 'string' ? e.stdout : ''
    stderr = typeof e.stderr === 'string' ? e.stderr : ''
  }
  if (code === AIAH_SKIP_EXIT) {
    return {
      outcome: 'skipped',
      reason: firstLine(stderr) || 'no aiah backend available',
    }
  }
  if (code !== 0) {
    return {
      outcome: 'failed',
      reason: `aiah ${task} exited ${code}: ${firstLine(stderr)}`,
    }
  }
  return { outcome: 'ok', stdout }
}

/**
 * Spawn one aiah invocation and parse its stdout as a single JSON value.
 * Exit-code mapping is `spawnAiahRaw`'s. Never throws.
 */
export async function spawnAiah(
  args: readonly string[],
  config: RunAiahConfig,
): Promise<AiahRun> {
  const raw = await spawnAiahRaw(args, config, config.timeoutMs + 30_000)
  if (raw.outcome !== 'ok') {
    return raw
  }
  try {
    return { outcome: 'ok', value: JSON.parse(raw.stdout) }
  } catch {
    return {
      outcome: 'failed',
      reason: `aiah ${args[0] ?? 'run'} printed unparseable JSON`,
    }
  }
}

/**
 * Run one single-shot aiah task with `input` as its text payload and a hard
 * timeout. The payload travels via a temp file and `--input` — never argv,
 * which would leak diff content into the process table. Exit-code mapping is
 * `spawnAiah`'s. Never throws.
 */
export async function runAiah(
  task: AiahTask,
  input: string,
  config: RunAiahConfig,
): Promise<AiahRun> {
  let tmpDir: string | undefined
  try {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'vowen-aiah-'))
    const inputPath = path.join(tmpDir, 'input.txt')
    await writeFile(inputPath, input, 'utf8')
    return await spawnAiah([task, '--input', inputPath], config)
  } catch (e) {
    return { outcome: 'failed', reason: errorMessage(e) }
  } finally {
    if (tmpDir) {
      await strictDelete(tmpDir, { base: os.tmpdir() }).catch(() => undefined)
    }
  }
}

/**
 * One task in an aiah batch manifest. `input` as an object is serialized by
 * the CLI into exactly what the task's single-shot stdin would carry.
 */
export interface AiahBatchEntry {
  readonly id: string
  readonly input: string | Record<string, unknown>
  readonly task: AiahTask
}

/**
 * One batch task's result line, as the CLI reports it: failures are in-band
 * per task and never fail the batch.
 */
export type AiahBatchLine =
  | { readonly id: string; readonly ok: true; readonly value: unknown }
  | { readonly id: string; readonly ok: false; readonly error: string }

/**
 * One batch run's outcome. `skipped` and `failed` mirror AiahRun; `ok`
 * carries every task's result line in manifest order.
 */
export type AiahBatchRun =
  | { readonly outcome: 'ok'; readonly lines: readonly AiahBatchLine[] }
  | { readonly outcome: 'skipped'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly reason: string }

/**
 * Run many aiah tasks over ONE backend launch (`aiah batch`, CLI >= 0.2.1).
 * The manifest travels via a temp JSONL file and `--input` — never argv.
 * `timeoutMs` is the PER-TASK budget (the CLI's semantic); the spawn
 * backstop scales with the entry count so a long batch is never killed by a
 * single-task budget. Exit 69 maps to `skipped` (no backend — the whole
 * batch clean-skips); per-task failures come back in-band as ok:false
 * lines. Never throws.
 */
export async function runAiahBatch(
  entries: readonly AiahBatchEntry[],
  config: RunAiahConfig,
): Promise<AiahBatchRun> {
  if (entries.length === 0) {
    return { outcome: 'skipped', reason: 'empty batch — nothing to run' }
  }
  let tmpDir: string | undefined
  try {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'vowen-aiah-'))
    const manifestPath = path.join(tmpDir, 'manifest.jsonl')
    await writeFile(
      manifestPath,
      `${entries.map(e => JSON.stringify(e)).join('\n')}\n`,
      'utf8',
    )
    const raw = await spawnAiahRaw(
      ['batch', '--input', manifestPath],
      config,
      config.timeoutMs * entries.length + 30_000,
    )
    if (raw.outcome !== 'ok') {
      return raw
    }
    const lines: AiahBatchLine[] = []
    const rawLines = raw.stdout.split(/\r?\n/)
    for (let i = 0, { length } = rawLines; i < length; i += 1) {
      const line = rawLines[i]!
      if (line.trim() === '') {
        continue
      }
      try {
        lines.push(JSON.parse(line) as AiahBatchLine)
      } catch {
        return {
          outcome: 'failed',
          reason: 'aiah batch printed an unparseable result line',
        }
      }
    }
    return { outcome: 'ok', lines }
  } catch (e) {
    return { outcome: 'failed', reason: errorMessage(e) }
  } finally {
    if (tmpDir) {
      await strictDelete(tmpDir, { base: os.tmpdir() }).catch(() => undefined)
    }
  }
}

/**
 * First non-empty line of a diagnostic blob, capped for log hygiene. Pure.
 */
function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => l.length > 0)
  return (line ?? '').slice(0, 200)
}
