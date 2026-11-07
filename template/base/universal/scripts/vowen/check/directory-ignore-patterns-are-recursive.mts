#!/usr/bin/env node
/**
 * @file Require recursive positive directory ignores in keel and repo oxlint
 *   and oxfmt JSON configs. Directory enumeration can prune a matched
 *   directory, while explicit file arguments need a pattern that also matches
 *   descendants. --fix changes only root ignorePatterns string tokens and
 *   preserves order.
 */

import { existsSync, lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  isPathSeparator,
  normalizePath,
} from '@fleet/lib-stable/paths/normalize'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const CONFIG_FILES = [
  '.config/vowen/oxlintrc.json',
  '.config/repo/oxlintrc.dogfood.json',
  '.config/repo/oxlintrc.json',
  '.config/vowen/oxfmtrc.json',
  '.config/repo/oxfmtrc.json',
]

const KEEL_DIRECTORIES = new Set([
  '.agents',
  '.cache',
  '.claude',
  '.config',
  '.git',
  '.git-hooks',
  '.github',
  '.pnpm-store',
  '.type-coverage',
  '.vscode',
  'coverage',
  'coverage-isolated',
  'dist',
  'node_modules',
  'patches',
  'test/fixtures',
  'test/vowen',
  'test/packages',
  'test/repo',
  'tests/fixtures',
  'upstream',
])

export interface DirectoryIgnoreFinding {
  index: number
  pattern: string
  replacement: string
}

interface IgnoreToken {
  end: number
  pattern: string
}

function containsBackslash(value: string): boolean {
  for (let i = 0, { length } = value; i < length; i += 1) {
    if (value.charCodeAt(i) === 92 /* '\\' */) {
      return true
    }
  }
  return false
}

function directoryIgnoreSuffix(
  value: string,
  root: string,
): string | undefined {
  const markedDirectory = isPathSeparator(value.charCodeAt(value.length - 1))
  const pattern = normalizePath(value)
  if (
    value !== value.trim() ||
    value.startsWith('!') ||
    containsBackslash(value)
  ) {
    return undefined
  }
  const bare = normalizePath(
    pattern.startsWith('**/') ? pattern.slice(3) : pattern,
  )
  let target = normalizePath(bare)
  if (target.startsWith('./')) {
    target = normalizePath(target.slice(2))
  } else if (target.startsWith('/')) {
    target = normalizePath(target.slice(1))
  }
  if (
    !target ||
    /[!*?[\]{}]/.test(target) ||
    target.split('/').some(segment => segment === '.' || segment === '..') ||
    path.isAbsolute(target)
  ) {
    return undefined
  }
  const entry = lstatSync(path.join(root, target), { throwIfNoEntry: false })
  if (
    entry
      ? !entry.isDirectory()
      : !markedDirectory && !KEEL_DIRECTORIES.has(target)
  ) {
    return undefined
  }
  return markedDirectory ? '**' : '/**'
}

function hasRootIgnorePatterns(content: string): boolean {
  const config: unknown = JSON.parse(content)
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('Expected a JSON config object.')
  }
  const patterns: unknown = Reflect.get(config, 'ignorePatterns')
  if (patterns === undefined) {
    return false
  }
  if (
    !Array.isArray(patterns) ||
    patterns.some(pattern => typeof pattern !== 'string')
  ) {
    throw new TypeError(
      'Expected root ignorePatterns to be an array of strings.',
    )
  }
  return true
}

function decodeJsonString(spelling: string): string {
  const value: unknown = JSON.parse(spelling)
  if (typeof value !== 'string') {
    throw new TypeError('Expected a JSON string token.')
  }
  return value
}

function rootIgnoreTokens(content: string): IgnoreToken[] {
  if (!hasRootIgnorePatterns(content)) {
    return []
  }
  let depth = 0
  let property = ''
  let active = false
  let tokens: IgnoreToken[] = []
  // Match complete escaped JSON strings or container delimiters. JSON.parse
  // already validated syntax, so delimiters inside strings never change depth.
  for (const token of content.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
    const spelling = token[0]
    if (spelling === '[' || spelling === '{') {
      if (depth === 1 && spelling === '[' && property === 'ignorePatterns') {
        active = true
        tokens = []
      }
      depth += 1
    } else if (spelling === ']' || spelling === '}') {
      if (depth === 2) {
        active = false
      }
      depth -= 1
    } else {
      const value = decodeJsonString(spelling)
      if (depth === 1) {
        property = value
      }
      if (active && depth === 2) {
        tokens.push({ end: token.index + spelling.length - 1, pattern: value })
      }
    }
  }
  return tokens
}

export function rewriteDirectoryIgnores(config: {
  content: string
  root: string
}): { content: string; findings: DirectoryIgnoreFinding[] } {
  const findings: DirectoryIgnoreFinding[] = []
  const edits: Array<{ end: number; suffix: string }> = []
  const tokens = rootIgnoreTokens(config.content)
  for (const [index, token] of tokens.entries()) {
    const suffix = directoryIgnoreSuffix(token.pattern, config.root)
    if (suffix === undefined) {
      continue
    }
    findings.push({
      index,
      pattern: token.pattern,
      replacement: token.pattern + suffix,
    })
    edits.push({ end: token.end, suffix })
  }
  let content = config.content
  for (let i = edits.length - 1; i >= 0; i -= 1) {
    const edit = edits[i]!
    content = content.slice(0, edit.end) + edit.suffix + content.slice(edit.end)
  }
  return { content, findings }
}

export function scanDirectoryIgnores(config: {
  root: string
  fix?: boolean | undefined
}): {
  configs: number
  findings: Array<DirectoryIgnoreFinding & { config: string }>
  errors: Array<{ config: string; message: string }>
} {
  const findings: Array<DirectoryIgnoreFinding & { config: string }> = []
  const errors: Array<{ config: string; message: string }> = []
  let configs = 0
  for (let i = 0, { length } = CONFIG_FILES; i < length; i += 1) {
    const file = CONFIG_FILES[i]!
    const target = path.join(config.root, file)
    if (!existsSync(target)) {
      continue
    }
    configs += 1
    try {
      const content = readFileSync(target, 'utf8')
      const result = rewriteDirectoryIgnores({ content, root: config.root })
      findings.push(
        ...result.findings.map(finding => ({
          __proto__: null,
          ...finding,
          config: file,
        })),
      )
      if (config.fix && result.content !== content) {
        writeThroughMirrorLock(target, result.content)
      }
    } catch (error) {
      errors.push({ config: file, message: errorMessage(error) })
    }
  }
  return { configs, findings, errors }
}

interface MainOptions {
  args?: readonly string[] | undefined
  root?: string | undefined
}

function directoryIgnoreArguments(options?: MainOptions | undefined): {
  fix: boolean
  quiet: boolean
  root: string
} {
  const opts = { __proto__: null, ...options }
  const { values } = parseArgs({
    args: getScriptArgs({ argv: opts.args }),
    options: {
      fix: { type: 'boolean' },
      quiet: { type: 'boolean' },
      root: { type: 'string' },
    },
  })
  const result = {
    __proto__: null,
    fix: values.fix === true,
    quiet: values.quiet === true,
    root: path.resolve(opts.root ?? REPO_ROOT, values.root ?? '.'),
  }
  return result
}

export function main(options?: MainOptions | undefined): number {
  const { fix, quiet, root } = directoryIgnoreArguments(options)
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    logger.error(
      `Cannot inspect directory ignores. Where: ${root}. Wanted: an existing directory. Fix: pass --root with the repo or canonical template root.`,
    )
    return 1
  }
  const scan = scanDirectoryIgnores({ root, fix })
  for (const error of scan.errors) {
    logger.error(
      `Cannot inspect directory ignores. Where: ${error.config}. Saw: ${error.message} Fix: repair the JSON config before running --fix.`,
    )
  }
  if (!fix) {
    for (const finding of scan.findings) {
      logger.error(
        `Directory ignore does not cover descendants. Where: ${finding.config}:ignorePatterns[${finding.index}].\n` +
          `Saw: ${finding.pattern}. Wanted: ${finding.replacement}.\n` +
          'Why: directory enumeration can prune a matched directory, but explicit file arguments need a descendant match.\n' +
          'Fix: append the recursive suffix in place, or run node scripts/vowen/check/directory-ignore-patterns-are-recursive.mts --fix (use --root template/base/universal for canonical configs).',
      )
    }
  }
  if (scan.errors.length || (!fix && scan.findings.length)) {
    return 1
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      `Directory ignores are recursive across ${scan.configs} config(s), with ${fix ? scan.findings.length : 0} pattern(s) fixed.`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that positive directory ignores cover explicitly supplied descendant files',
  help: `Usage: node scripts/vowen/check/directory-ignore-patterns-are-recursive.mts [flags]

  --fix          make confirmed directory ignores recursive without reordering rules
  --root <dir>   inspect this repo or canonical template root instead of the checkout
  --quiet        suppress debug details

Checks root ignorePatterns in keel/repo oxlintrc and oxfmtrc JSON configs.
File globs, unknown directory names, and negations remain unchanged.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
