#!/usr/bin/env node
import process from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { keelCheckScript, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  writeScriptStderr,
  writeScriptStdout,
} from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export const PATH_CHECKS = [
  {
    name: 'canonicality',
    script: keelCheckScript('paths-are-canonical.mts'),
    flags: ['--quiet', '--explain', '--show-hashes'],
  },
  {
    name: 'construction and inheritance',
    script: keelCheckScript('paths-are-constructed-once.mts'),
    flags: ['--quiet', '--self-test'],
  },
  {
    name: 'normalization',
    script: keelCheckScript('paths-are-normalized-before-match-at-commit.mts'),
    flags: ['--quiet'],
  },
  {
    name: 'domain layout',
    script: keelCheckScript('paths-follow-source-domains.mts'),
    flags: [],
  },
] as const

export interface PathCheckResult {
  readonly name: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

function pathCheckResult(name: string, result: unknown): PathCheckResult {
  if (result === null || typeof result !== 'object') {
    return { name, exitCode: 1, stdout: '', stderr: errorMessage(result) }
  }
  const code = 'code' in result ? result.code : undefined
  const stdout =
    'stdout' in result && typeof result.stdout === 'string' ? result.stdout : ''
  const stderr =
    'stderr' in result && typeof result.stderr === 'string' ? result.stderr : ''
  return {
    name,
    exitCode:
      typeof code === 'number' &&
      Number.isInteger(code) &&
      code >= 0 &&
      code <= 255
        ? code
        : 1,
    stdout,
    stderr: stderr || (code === 0 ? '' : errorMessage(result)),
  }
}

export async function main(
  options: { argv?: readonly string[] | undefined } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? process.argv.slice(2)
  const { values } = parseArgs({
    args: [...argv],
    options: {
      explain: { type: 'boolean' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean' },
      'self-test': { type: 'boolean' },
      'show-hashes': { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  })
  const checks: PathCheckResult[] = []
  for (const check of PATH_CHECKS) {
    const args = check.flags.filter(flag => argv.includes(flag))
    let result: unknown
    try {
      result = await spawn(process.execPath, [check.script, ...args], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
        stdioString: true,
      })
    } catch (error) {
      result = error
    }
    const verdict = pathCheckResult(check.name, result)
    checks.push(verdict)
    if (!values.json) {
      if (verdict.stdout) {
        writeScriptStdout(
          verdict.stdout.endsWith('\n')
            ? verdict.stdout
            : `${verdict.stdout}\n`,
        )
      }
      if (verdict.stderr) {
        writeScriptStderr(
          verdict.stderr.endsWith('\n')
            ? verdict.stderr
            : `${verdict.stderr}\n`,
        )
      }
    }
  }
  return {
    exitCode: checks.some(check => check.exitCode !== 0) ? 1 : 0,
    data: { checks },
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks path layout, canonicality, construction, inheritance, and normalization',
  help: `Usage: pnpm run check:paths [flags]

  --quiet        silent on clean
  --explain      include canonicality fix suggestions
  --show-hashes  include canonicality exemption hashes
  --self-test    verify the duplicate construction detector
  --json         report all check results as one JSON document`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
