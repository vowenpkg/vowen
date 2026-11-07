import { mkdtemp, open, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { stringifyWithFormatting } from '@fleet/lib-stable/json/format'

import { resolveOdaiBin, spawnOdai } from '../../ai/odai.mts'
import { strictDelete } from '../../fs/strict.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { loadContract } from './contract.mts'
import { prepare } from './prepare.mts'
import { trustedChecks, verify } from './verify.mts'

const LOCKSTEP_ASSIST_TIMEOUT_MS = 120_000

const SCRIPT_META = {
  describe: 'prepare, analyze, and verify one declared lockstep row',
  help: `Usage: pnpm run lockstep:assist --row <id> [--base <sha>] --checks <file>
  --row <id>       One manifest row.
  --base <sha>     Previous upstream commit, required unless declared.
  --checks <file>  Trusted JSON command arrays, never model output.
  --json           Emit the structured script result.
Verification copies tracked files to os.tmpdir(). It does not copy dependencies.
Trusted checks can install dependencies in that copy. Commands retain host authority.`,
  json: 'result' as const,
}

export interface LockstepAssistDependencies {
  loadContract: typeof loadContract
  prepare: typeof prepare
  resolveOdaiBin: typeof resolveOdaiBin
  spawnOdai: typeof spawnOdai
  verify: typeof verify
}

export interface LockstepAssistConfig {
  base?: string | undefined
  checks: string
  repo: string
  row: string
}

export function parseLockstepAssistOptions(
  args: string[],
): LockstepAssistConfig {
  const parsed = parseArgs({
    args,
    allowPositionals: false,
    strict: true,
    options: {
      row: { type: 'string' },
      base: { type: 'string' },
      checks: { type: 'string' },
    },
  })
  if (!parsed.values.row) {
    throw new Error(
      'Lockstep row is missing. Where: lockstep:assist arguments. Saw no --row value; wanted one declared row. Fix: pass --row <id>.',
    )
  }
  if (!parsed.values.checks) {
    throw new Error(
      'Trusted checks are missing. Where: lockstep:assist arguments. Saw no --checks value; wanted a trusted command file. Fix: pass --checks <file>.',
    )
  }
  return {
    base: parsed.values.base,
    checks: path.resolve(REPO_ROOT, parsed.values.checks),
    repo: REPO_ROOT,
    row: parsed.values.row,
  }
}

export async function readLockstepAssistJson(
  file: string | undefined,
  flag: string,
): Promise<unknown> {
  if (!file) {
    throw new Error(`Missing ${flag}.`)
  }
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(2_000_001)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        size,
        buffer.length - size,
        size,
      )
      if (bytesRead === 0) {
        break
      }
      size += bytesRead
    }
    if (size > 2_000_000) {
      throw new Error(`${flag} exceeds the 2MB input limit.`)
    }
    return JSON.parse(buffer.subarray(0, size).toString('utf8'))
  } finally {
    await handle.close()
  }
}

export async function runLockstepAssist(
  config: LockstepAssistConfig,
  dependencies: LockstepAssistDependencies = {
    loadContract,
    prepare,
    resolveOdaiBin,
    spawnOdai,
    verify,
  },
) {
  const contract = await dependencies.loadContract()
  const input = contract.parseLockstepInput(
    dependencies.prepare({
      repo: config.repo,
      row: config.row,
      base: config.base,
    }),
  )
  const checks = trustedChecks(
    await readLockstepAssistJson(config.checks, '--checks'),
  )
  const bin = dependencies.resolveOdaiBin()
  if (!bin) {
    throw new Error(
      'Odai is unavailable. Where: lockstep:assist analysis. Saw no executable; wanted the installed lockstep analyzer. Fix: install odai or set ODAI_BIN.',
    )
  }
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'keel-lockstep-assist-'),
  )
  const inputPath = path.join(temporary, 'work-item.json')
  try {
    await writeFile(
      inputPath,
      stringifyWithFormatting(input as unknown as Record<string, unknown>, {
        indent: 2,
        newline: '\n',
      }),
    )
    const result = await dependencies.spawnOdai(
      lockstepAnalyzeArgs(inputPath),
      {
        bin,
        cwd: config.repo,
        timeoutMs: LOCKSTEP_ASSIST_TIMEOUT_MS,
      },
    )
    if (result.outcome !== 'ok') {
      throw new Error(result.reason)
    }
    const analysis = contract.validateLockstepAnalysis(input, result.value)
    const verification = await dependencies.verify(
      {
        base: config.base,
        repo: config.repo,
        input,
        result: analysis,
        checks,
        timeoutMs: LOCKSTEP_ASSIST_TIMEOUT_MS,
      },
      contract,
    )
    return { __proto__: null, input, analysis, verification }
  } finally {
    await strictDelete(temporary, { base: os.tmpdir() })
  }
}

export function lockstepAnalyzeArgs(input: string): string[] {
  return ['lockstep', '--input', input]
}

export async function lockstepAssistMain() {
  const config = parseLockstepAssistOptions(getScriptArgs())
  const data = await runLockstepAssist(config)
  const failed = !data.verification.verified
  getScriptLogger().log(
    failed
      ? 'Lockstep verification failed. Use --json for the report.'
      : 'Lockstep analysis and verification passed. Use --json for the report.',
  )
  return { __proto__: null, exitCode: failed ? 1 : 0, data }
}

if (isMainModule(import.meta.url)) {
  runMain(lockstepAssistMain, SCRIPT_META)
}
