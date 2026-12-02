#!/usr/bin/env node
/**
 * @file Verify script output provenance and freshness: every tracked output
 *   (including any `*.generated.*` file anywhere in the repo) must declare a
 *   committed `.mts` generator in `.config/script-outputs.json` and match its
 *   regenerated result.
 */

import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  DEFAULT_OUTPUTS_MANIFEST,
  findMisplacedConfigData,
  findUnregisteredOutputs,
  loadOutputsManifest,
  validateOutputsManifest,
} from './outputs-manifest.mts'
import type {
  OutputDirRule,
  OutputsManifestViolation,
  ScriptOutputSpec,
  ScriptOutputsManifest,
} from './outputs-manifest.mts'
import { readFlagValue } from './shared.mts'

export {
  DEFAULT_OUTPUTS_MANIFEST,
  findMisplacedConfigData,
  findUnregisteredOutputs,
  loadOutputsManifest,
  validateOutputsManifest,
}
export type {
  OutputDirRule,
  OutputsManifestViolation,
  ScriptOutputSpec,
  ScriptOutputsManifest,
}

export interface OutputCheckResult {
  output: string
  generator: string
  ok: boolean
  reason?: string
  fixCommand?: string
}

export interface OutputsCheckSummary {
  ok: boolean
  checked: number
  results: OutputCheckResult[]
  unregistered: string[]
}

export type ExecRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
) => { status: number; stderr: string }

export type AsyncExecRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<{ status: number; stderr: string }>

export function defaultExec(
  command: string,
  args: readonly string[],
  cwd: string,
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return {
    status: result.status ?? 1,
    stderr: (result.stderr || result.stdout || '').trim(),
  }
}

export function defaultAsyncExec(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<{ status: number; stderr: string }> {
  return new Promise(resolve => {
    execFile(
      command,
      [...args],
      { cwd, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ status: 0, stderr: (stderr || stdout || '').trim() })
          return
        }
        const rawCode: unknown = error.code
        const code = typeof rawCode === 'number' ? rawCode : 1
        resolve({
          status: code,
          stderr: (stderr || stdout || error.message).trim(),
        })
      },
    )
  })
}

export function normalizeWithIgnorePatterns(
  text: string,
  ignorePatterns: readonly string[] = [],
): string {
  let normalized = text
  for (const pattern of ignorePatterns) {
    let regex: RegExp
    try {
      regex = new RegExp(pattern, 'gu')
    } catch (error) {
      throw new Error(
        `Invalid ignorePattern regex "${pattern}": ${String(error)}`,
        { cause: error },
      )
    }
    normalized = normalized.replace(regex, '<IGNORED>')
  }
  return normalized
}

function verifyByCheckArgs(
  rootDir: string,
  spec: ScriptOutputSpec,
  runner: ExecRunner,
): OutputCheckResult {
  const execResult = runner(
    process.execPath,
    [spec.generator, ...spec.checkArgs!],
    rootDir,
  )
  if (execResult.status !== 0) {
    return {
      output: spec.output,
      generator: spec.generator,
      ok: false,
      reason:
        execResult.stderr ||
        `generator check exited with status ${execResult.status}`,
    }
  }
  return { output: spec.output, generator: spec.generator, ok: true }
}

function verifyByTempDiff(
  rootDir: string,
  spec: ScriptOutputSpec,
  runner: ExecRunner,
): OutputCheckResult {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'acorn-code-is-law-'))
  try {
    const tempOut = path.join(tempDir, path.basename(spec.output))
    const args = [
      spec.generator,
      ...(spec.args ?? []),
      spec.outputFlag!,
      tempOut,
    ]
    const execResult = runner(process.execPath, args, rootDir)
    if (execResult.status !== 0) {
      return {
        output: spec.output,
        generator: spec.generator,
        ok: false,
        reason:
          execResult.stderr ||
          `generator exited with status ${execResult.status}`,
      }
    }
    const expected = normalizeWithIgnorePatterns(
      readFileSync(tempOut, 'utf8'),
      spec.ignorePatterns,
    )
    const actual = normalizeWithIgnorePatterns(
      readFileSync(path.resolve(rootDir, spec.output), 'utf8'),
      spec.ignorePatterns,
    )
    if (actual !== expected) {
      const fixCommand = `node ${spec.generator} ${(spec.args ?? []).join(' ')}`.trim()
      return {
        output: spec.output,
        generator: spec.generator,
        ok: false,
        reason: `output differs from regenerated result; regenerate with: ${fixCommand}`,
        fixCommand,
      }
    }
    return { output: spec.output, generator: spec.generator, ok: true }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

function validateSpecPreconditions(
  rootDir: string,
  spec: ScriptOutputSpec,
): OutputCheckResult | undefined {
  if (!spec.generator.endsWith('.mts')) {
    return {
      output: spec.output,
      generator: spec.generator,
      ok: false,
      reason:
        'code-is-law requires every generator to be a committed .mts script',
    }
  }
  if (!existsSync(path.resolve(rootDir, spec.generator))) {
    return {
      output: spec.output,
      generator: spec.generator,
      ok: false,
      reason: `generator script not found: ${spec.generator}`,
    }
  }
  if (!existsSync(path.resolve(rootDir, spec.output))) {
    return {
      output: spec.output,
      generator: spec.generator,
      ok: false,
      reason: `output file missing: ${spec.output}`,
    }
  }
  return undefined
}

export function verifyScriptOutput(
  rootDir: string,
  spec: ScriptOutputSpec,
  runner: ExecRunner = defaultExec,
): OutputCheckResult {
  const invalid = validateSpecPreconditions(rootDir, spec)
  if (invalid) {
    return invalid
  }
  if (spec.checkArgs && spec.checkArgs.length > 0) {
    return verifyByCheckArgs(rootDir, spec, runner)
  }
  if (spec.outputFlag) {
    return verifyByTempDiff(rootDir, spec, runner)
  }
  return {
    output: spec.output,
    generator: spec.generator,
    ok: false,
    reason: 'manifest entry must specify either "checkArgs" or "outputFlag"',
  }
}

export async function verifyScriptOutputAsync(
  rootDir: string,
  spec: ScriptOutputSpec,
  runner: AsyncExecRunner = defaultAsyncExec,
): Promise<OutputCheckResult> {
  const invalid = validateSpecPreconditions(rootDir, spec)
  if (invalid) {
    return invalid
  }
  if (spec.checkArgs && spec.checkArgs.length > 0) {
    const execResult = await runner(
      process.execPath,
      [spec.generator, ...spec.checkArgs],
      rootDir,
    )
    if (execResult.status !== 0) {
      return {
        output: spec.output,
        generator: spec.generator,
        ok: false,
        reason:
          execResult.stderr ||
          `generator check exited with status ${execResult.status}`,
      }
    }
    return { output: spec.output, generator: spec.generator, ok: true }
  }
  if (spec.outputFlag) {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'acorn-code-is-law-'))
    try {
      const tempOut = path.join(tempDir, path.basename(spec.output))
      const execResult = await runner(
        process.execPath,
        [spec.generator, ...(spec.args ?? []), spec.outputFlag, tempOut],
        rootDir,
      )
      if (execResult.status !== 0) {
        return {
          output: spec.output,
          generator: spec.generator,
          ok: false,
          reason:
            execResult.stderr ||
            `generator exited with status ${execResult.status}`,
        }
      }
      const expected = normalizeWithIgnorePatterns(
        readFileSync(tempOut, 'utf8'),
        spec.ignorePatterns,
      )
      const actual = normalizeWithIgnorePatterns(
        readFileSync(path.resolve(rootDir, spec.output), 'utf8'),
        spec.ignorePatterns,
      )
      if (actual !== expected) {
        const fixCommand = `node ${spec.generator} ${(spec.args ?? []).join(' ')}`.trim()
        return {
          output: spec.output,
          generator: spec.generator,
          ok: false,
          reason: `output differs from regenerated result; regenerate with: ${fixCommand}`,
          fixCommand,
        }
      }
      return { output: spec.output, generator: spec.generator, ok: true }
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
  return {
    output: spec.output,
    generator: spec.generator,
    ok: false,
    reason: 'manifest entry must specify either "checkArgs" or "outputFlag"',
  }
}

export async function checkScriptOutputsAsync(
  rootDir = REPO_ROOT,
  options: {
    manifestPath?: string
    filterOutput?: string
    runner?: AsyncExecRunner
    concurrency?: number
  } = {},
): Promise<OutputsCheckSummary> {
  const manifest = loadOutputsManifest(
    rootDir,
    options.manifestPath ?? DEFAULT_OUTPUTS_MANIFEST,
  )
  const selected = options.filterOutput
    ? manifest.outputs.filter(entry => entry.output === options.filterOutput)
    : manifest.outputs
  const baseRunner = options.runner ?? defaultAsyncExec
  const inFlight = new Map<string, ReturnType<AsyncExecRunner>>()
  const runner: AsyncExecRunner = (cmd, args, cwd) => {
    const key = `${cmd}\0${args.join('\0')}\0${cwd}`
    let pending = inFlight.get(key)
    if (!pending) {
      pending = baseRunner(cmd, args, cwd)
      inFlight.set(key, pending)
    }
    return pending
  }
  const concurrency = Math.max(1, options.concurrency ?? 4)
  const results: OutputCheckResult[] = Array.from({ length: selected.length })
  let cursor = 0
  async function worker() {
    while (cursor < selected.length) {
      const index = cursor
      cursor += 1
      results[index] = await verifyScriptOutputAsync(
        rootDir,
        selected[index]!,
        runner,
      )
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, selected.length) }, () =>
      worker(),
    ),
  )
  const unregistered = options.filterOutput
    ? []
    : findUnregisteredOutputs(rootDir, manifest)
  return {
    ok: results.every(result => result.ok) && unregistered.length === 0,
    checked: results.length,
    results,
    unregistered,
  }
}

export function checkScriptOutputs(
  rootDir = REPO_ROOT,
  options: {
    manifestPath?: string
    filterOutput?: string
    runner?: ExecRunner
  } = {},
): OutputsCheckSummary {
  const manifest = loadOutputsManifest(
    rootDir,
    options.manifestPath ?? DEFAULT_OUTPUTS_MANIFEST,
  )
  const selected = options.filterOutput
    ? manifest.outputs.filter(entry => entry.output === options.filterOutput)
    : manifest.outputs
  const results = selected.map(spec =>
    verifyScriptOutput(rootDir, spec, options.runner ?? defaultExec),
  )
  const unregistered = options.filterOutput
    ? []
    : findUnregisteredOutputs(rootDir, manifest)
  return {
    ok: results.every(result => result.ok) && unregistered.length === 0,
    checked: results.length,
    results,
    unregistered,
  }
}

export function runCheckOutputsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
  runner: ExecRunner = defaultExec,
): number {
  const summary = checkScriptOutputs(rootDir, {
    manifestPath: readFlagValue(args, '--config') ?? DEFAULT_OUTPUTS_MANIFEST,
    filterOutput: readFlagValue(args, '--output'),
    runner,
  })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(`Script outputs check passed (${summary.checked} verified).`)
  } else {
    for (const item of summary.results) {
      if (!item.ok) {
        console.error(`FAIL ${item.output} (${item.generator}): ${item.reason}`)
      }
    }
    for (const file of summary.unregistered) {
      console.error(
        `FAIL unregistered output "${file}": register its committed .mts generator in ${DEFAULT_OUTPUTS_MANIFEST}.`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify tracked script outputs and *.generated.* files match their .mts generators',
  help: 'Usage: node packages/check/codify/check-outputs.mts [--config <path>] [--output <path>] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckOutputsCli, meta)
}
