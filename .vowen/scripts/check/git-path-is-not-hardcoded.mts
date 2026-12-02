#!/usr/bin/env node
/*
 * @file `check --all` gate: no tracked script or hook hardcodes
 *   `/Applications/Xcode.app/.../git`. Every git invocation resolves through
 *   `PATH`, so it follows `xcode-select` to whichever toolchain is active
 *   instead of forcing full Xcode.app's copy (its license gate and
 *   background source-control indexer).
 */

import { readFileSync } from 'node:fs'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import { normalizePath } from './shared/paths.mts'

import { walkSimple } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import { getNativeTriggerFiles } from '../checks/native-scanner.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const HARDCODED_XCODE_GIT = 'Applications/Xcode.app'

// Decodes JS string escape sequences (line continuations, `\xHH`, `\uHHHH`,
// `\u{H+}`, and single-char identity escapes) into a superset text so we only
// pay AST parsing when a string literal could actually decode to the target.
const JS_ESCAPE_RE =
  /\\(?:\r\n|[\r\n\u2028\u2029]|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]+)\}|(.))/g

function decodePotentialEscapes(source: string): string {
  return source.replace(
    JS_ESCAPE_RE,
    (
      _match,
      hex2: string | undefined,
      hex4: string | undefined,
      hexBrace: string | undefined,
      ident: string | undefined,
    ) => {
      if (hex2 !== undefined) {
        return String.fromCharCode(Number.parseInt(hex2, 16))
      }
      if (hex4 !== undefined) {
        return String.fromCharCode(Number.parseInt(hex4, 16))
      }
      if (hexBrace !== undefined) {
        const cp = Number.parseInt(hexBrace, 16)
        return cp <= 0x10_ff_ff ? String.fromCodePoint(cp) : ''
      }
      return ident ?? ''
    },
  )
}

// Walks parsed `Literal` nodes, so a comment mention never counts.
export function hasHardcodedXcodeGit(source: string): boolean {
  const hasRaw = source.includes(HARDCODED_XCODE_GIT)
  if (
    !hasRaw &&
    !source.includes('\\u') &&
    !source.includes('\\x') &&
    !source.includes('\\\n') &&
    !source.includes('\\\r')
  ) {
    return false
  }
  if (
    !hasRaw &&
    !decodePotentialEscapes(source).includes(HARDCODED_XCODE_GIT)
  ) {
    return false
  }
  let found = false
  try {
    walkSimple(source, {
      Literal(node: AcornNode) {
        const value = node['value']
        if (typeof value === 'string' && value.includes(HARDCODED_XCODE_GIT)) {
          found = true
        }
      },
    })
  } catch {
    return false
  }
  return found
}

// This check and its test name the literal path on purpose, as detection
// subject and fixtures - exempt both from their own gate.
const SELF_EXEMPT_RE = /git-path-is-not-hardcoded(?:\.test)?\.mts$/

function trackedSourceFiles(): string[] {
  const prefiltered = getNativeTriggerFiles('xcode-git', REPO_ROOT)
  if (prefiltered) {
    return prefiltered
      .filter(p => /\.(?:cjs|cts|js|mjs|mts|sh|ts)$/.test(p))
      .filter(p => !SELF_EXEMPT_RE.test(p))
      .map(normalizePath)
  }
  const result = gitSync(['ls-files', '-z'], {
    cwd: REPO_ROOT,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    return []
  }
  const { stdout } = result
  const listed = typeof stdout === 'string' ? stdout : String(stdout)
  return listed
    .split('\0')
    .filter(p => /\.(?:cjs|cts|js|mjs|mts|sh|ts)$/.test(p))
    .filter(p => !SELF_EXEMPT_RE.test(p))
    .map(normalizePath)
}

async function main(): Promise<number> {
  const argv = getScriptArgs()
  const quiet = argv.includes('--quiet')
  const scoped = argv.filter(a => !a.startsWith('-'))
  const files =
    scoped.length > 0 ? scoped.map(normalizePath) : trackedSourceFiles()
  const faults: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (hasHardcodedXcodeGit(source)) {
      faults.push(`  ${file}`)
    }
  }
  if (faults.length > 0) {
    logger.fail(
      `git path hardcoding (${faults.length}): a script hardcodes full Xcode.app's git.`,
    )
    for (let i = 0, { length } = faults; i < length; i += 1) {
      logger.error(faults[i]!)
    }
    logger.info('')
    logger.info(
      'Wanted: resolve `git` through PATH, so it follows xcode-select instead of forcing Xcode.app.',
    )
    logger.info('Fix: remove the hardcoded path, spawn `git` by name.')
    return 1
  }
  if (!quiet) {
    logger.info(
      '[git-path-is-not-hardcoded] no hardcoded Xcode.app git path found.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: "check that no tracked script hardcodes full Xcode.app's git path",
  help: `Usage: node .vowen/scripts/check/git-path-is-not-hardcoded.mts [paths...] [flags]
  [paths...]   scope the scan to these files
  --quiet      suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
