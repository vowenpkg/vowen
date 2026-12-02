#!/usr/bin/env node
/**
 * @file Keep quality work off the synchronous pre-commit path. Commits retain
 *   the security checks; lint, tests, type checks, builds, and coverage run in
 *   explicit validation or CI after the commit.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const HOOK_PATH = path.join('.git-hooks', 'vowen', 'pre-commit')
const QUALITY_SCRIPTS = new Set([
  'build',
  'check',
  'cover',
  'coverage',
  'lint',
  'test',
  'type',
  'typecheck',
])
const SHELL_PREFIXES = new Set(['!', 'command', 'exec', 'if', 'then'])
const STEP_RUNNERS = new Set([
  'run_pkg_step_bounded',
  'run_step',
  'run_step_bounded',
])
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const PACKAGE_MANAGER_VALUE_FLAGS = new Set([
  '--dir',
  '--filter',
  '--package',
  '-C',
])

function pushToken(tokens: string[], token: string): void {
  if (token) {
    tokens.push(token)
  }
}

function pushCommand(commands: string[][], tokens: string[]): void {
  if (tokens.length > 0) {
    commands.push(tokens)
  }
}

function isShellSeparator(character: string): boolean {
  return ['&', ';', '|'].includes(character)
}

function isPairedShellSeparator(
  character: string,
  next: string | undefined,
): boolean {
  return next === character && ['&', '|'].includes(character)
}

// Keep shell operators and quoted arguments intact while splitting commands.
function tokenizeShellLine(line: string): string[][] {
  const commands: string[][] = []
  let tokens: string[] = []
  let token = ''
  let quote = ''
  for (let index = 0; index < line.length; index++) {
    const character = line[index]!
    if (quote) {
      if (character === quote) {
        quote = ''
      } else {
        token += character
      }
      continue
    }
    if (["'", '"'].includes(character)) {
      quote = character
      continue
    }
    if (/\s/u.test(character)) {
      pushToken(tokens, token)
      token = ''
      continue
    }
    if (isShellSeparator(character)) {
      pushToken(tokens, token)
      token = ''
      pushCommand(commands, tokens)
      tokens = []
      if (isPairedShellSeparator(character, line[index + 1])) {
        index++
      }
      continue
    }
    token += character
  }
  pushToken(tokens, token)
  pushCommand(commands, tokens)
  return commands
}

function shellCommandScript(tokens: string[]): string | undefined {
  while (SHELL_PREFIXES.has(tokens[0] ?? '')) {
    tokens.shift()
  }
  const executable = tokens[0]
  if (STEP_RUNNERS.has(executable ?? '')) {
    return tokens[1]
  }
  if (PACKAGE_MANAGERS.has(executable ?? '')) {
    return packageManagerScript(tokens)
  }
  if (executable === 'node') {
    const target = path.basename(tokens[1] ?? '')
    // Strip supported script extensions from the direct Node target.
    return target.replace(/\.m(?:js|ts)$/u, '')
  }
  return undefined
}

function packageManagerScript(tokens: string[]): string | undefined {
  let tokenIndex = 1
  while (tokens[tokenIndex]?.startsWith('-')) {
    if (PACKAGE_MANAGER_VALUE_FLAGS.has(tokens[tokenIndex]!)) {
      tokenIndex++
    }
    tokenIndex++
  }
  if (['exec', 'run'].includes(tokens[tokenIndex] ?? '')) {
    tokenIndex++
  }
  return tokens[tokenIndex]
}

export function findBlockingQualitySteps(hookText: string): string[] {
  const findings: string[] = []
  // Accept LF and CRLF hook files.
  const lines = hookText.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const commands = tokenizeShellLine(line)
    for (const tokens of commands) {
      const scriptToken = shellCommandScript(tokens)
      const script = scriptToken?.split(':')[0]
      if (script && QUALITY_SCRIPTS.has(script)) {
        findings.push(`${script} (line ${index + 1})`)
      }
    }
  }
  return findings
}

function main(): void {
  const quiet = process.argv.includes('--quiet')
  if (!existsSync(HOOK_PATH)) {
    if (!quiet) {
      logger.log(`[precommit-steps-are-bounded] no ${HOOK_PATH}; skipping.`)
    }
    return
  }
  const findings = findBlockingQualitySteps(readFileSync(HOOK_PATH, 'utf8'))
  if (findings.length > 0) {
    logger.fail('[precommit-steps-are-bounded]')
    logger.error(
      `Blocking quality step(s): ${findings.join(', ')}. Where: ${HOOK_PATH}. ` +
        'Saw quality work on the synchronous commit path; wanted only the fast security checks. ' +
        'Fix: move quality validation to explicit post-commit checks or CI.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    logger.log(
      '[precommit-steps-are-bounded] pre-commit quality path is clear.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'check that blocking quality work stays out of the pre-commit hook',
  help: `Usage: node .vowen/scripts/check/precommit-steps-are-bounded.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
