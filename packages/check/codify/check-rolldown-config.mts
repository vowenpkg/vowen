#!/usr/bin/env node
/**
 * @file Enforce Rolldown/Rollup bundler configuration and plugin hygiene:
 *
 *   - Keep outputs auditable (no `minify: true`), preserve treeshaking
 *     (`treeshake: false` forbidden), forbid `eval` sourcemaps and `strict:
 *     false`, and reject hardcoded local filesystem paths.
 *   - Guard Rolldown hook `filter` regexes: forbid Unicode-aware shorthands
 *     (`\b`, `\B`, `\w`, `\W`, `\d`, `\D`) in `filter.code` regexes and
 *     lookarounds/backreferences (`(?=`, `(?!`, `(?<=`, `(?<!`, `\1`–`\9`,
 *     `\k<...>`) in `filter.code` or `filter.id` regexes. Issue:
 *     https://github.com/rolldown/rolldown/issues/12240 Source (latest affected
 *     tag v1.5.0):
 *     https://github.com/rolldown/rolldown/blob/v1.5.0/crates/rolldown_utils/src/js_regex.rs#L101-L166
 *   - Enforce Rolldown output and lifecycle hygiene per
 *     https://github.com/nodejs/undici/pull/6366: require `charset: 'ascii'`,
 *     strip JSDoc (`comments: { ..., jsdoc: false }` or `comments: false`),
 *     forbid deprecated `legalComments`, and close programmatic `rolldown()`
 *     handles in `try { ... } finally { await bundle.close() }`.
 *   - Enforce V8 explicit compile hint placement per
 *     https://rolldown.rs/reference/OutputOptions.postBanner#adding-a-v8-compile-hint-to-a-startup-chunk
 *     and https://github.com/rolldown/rolldown/issues/5344: forbid putting `//#
 *     allFunctionsCalledOnLoad` in `banner` (stripped by minifiers; use
 *     `postBanner`) and require chunk-scoped `postBanner: (chunk) => ...` on
 *     code-split builds so unused lazy chunks are not eagerly compiled.
 *
 * @law-upstream {"lawId":"rolldown-filter-regex","repo":"rolldown/rolldown","issue":12240,"kind":"issue","checkedTag":"v1.5.1","sourceUrl":"https://github.com/rolldown/rolldown/blob/v1.5.1/crates/rolldown_utils/src/js_regex.rs#L101-L166"}
 * @law-upstream {"lawId":"rolldown-output-hygiene","repo":"nodejs/undici","issue":6366,"kind":"pr","checkedTag":"v8.14.1","sourceUrl":"https://github.com/nodejs/undici/pull/6366"}
 * @law-upstream {"lawId":"rolldown-compile-hint","repo":"rolldown/rolldown","issue":5344,"kind":"issue","checkedTag":"v1.5.0","sourceUrl":"https://github.com/rolldown/rolldown/issues/5344"}
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import {
  ROLLDOWN_FILTER_REGEX_ISSUE_URL,
  ROLLDOWN_FILTER_REGEX_SOURCE_URL,
  ROLLDOWN_FILTER_REGEX_TAG,
  checkRolldownFilterRegexText,
  findMatchingBrace,
  findRegressFallbackFeature,
  findUnicodeShorthand,
  lineNumberAt,
} from './rolldown-filter-regex.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
} from './shared.mts'

export {
  ROLLDOWN_FILTER_REGEX_ISSUE_URL,
  ROLLDOWN_FILTER_REGEX_SOURCE_URL,
  ROLLDOWN_FILTER_REGEX_TAG,
  checkRolldownFilterRegexText,
  findRegressFallbackFeature,
  findUnicodeShorthand,
}

export interface RolldownConfigViolation {
  file: string
  line: number
  rule:
    | 'bundler-minified-output'
    | 'bundler-treeshake-disabled'
    | 'bundler-eval-sourcemap'
    | 'bundler-strict-disabled'
    | 'bundler-hardcoded-abs-path'
    | 'bundler-deprecated-legal-comments'
    | 'rolldown-filter-unicode-shorthand'
    | 'rolldown-filter-regress-fallback'
    | 'rolldown-missing-ascii-charset'
    | 'rolldown-missing-jsdoc-strip'
    | 'rolldown-unclosed-bundle'
    | 'rolldown-compile-hint-in-banner'
    | 'rolldown-unscoped-compile-hint'
    | 'rolldown-missing-direct-cjs-calls'
  message: string
}

export interface RolldownConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: RolldownConfigViolation[]
}

const ROOT_BUNDLER_RE =
  /^(?:rolldown|rollup)(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js)$/u
const CONFIG_BUNDLER_RE = /\.config\.(?:mts|ts|mjs|js)$/u
const SOURCE_EXT_RE = /\.[cm]?[jt]s$/u
const TEST_EXT_RE = /\.(?:test|spec)\.[cm]?[jt]s$/u

// Plugin directories scanned in addition to bundler config files.
const PLUGIN_DIRS = [
  '.config/rolldown',
  'packages/pasta/rolldown/plugins',
  'packages/pasta/rolldown/reference',
] as const

// Additional explicit config and programmatic Rolldown build entrypoints.
const EXTRA_ROLLDOWN_FILES = [
  'packages/pasta/rolldown/config.mts',
  'scripts/build/dist.mts',
  'scripts/build/packages.mts',
  'scripts/build/vpg/action.mts',
] as const

const DIRECT_CJS_CALLS_REQUIRED_FILES = new Set([
  'packages/pasta/rolldown/config.mts',
  'scripts/build/dist.mts',
  'scripts/build/packages.mts',
])

export const ROLLDOWN_OUTPUT_HYGIENE_PR_URL =
  'https://github.com/nodejs/undici/pull/6366'
export const ROLLDOWN_COMPILE_HINT_DOC_URL =
  'https://rolldown.rs/reference/OutputOptions.postBanner#adding-a-v8-compile-hint-to-a-startup-chunk'
export const ROLLDOWN_COMPILE_HINT_ISSUE_URL =
  'https://github.com/rolldown/rolldown/issues/5344'

const RULES: ReadonlyArray<{
  rule:
    | 'bundler-minified-output'
    | 'bundler-treeshake-disabled'
    | 'bundler-eval-sourcemap'
    | 'bundler-strict-disabled'
    | 'bundler-hardcoded-abs-path'
    | 'bundler-deprecated-legal-comments'
  re: RegExp
  message: string
}> = [
  {
    rule: 'bundler-minified-output',
    re: /\bminify\s*:\s*true\b/u,
    message:
      'Keep bundler output auditable; do not set minify: true in Rolldown/Rollup config.',
  },
  {
    rule: 'bundler-treeshake-disabled',
    re: /\btreeshake\s*:\s*false\b/u,
    message: 'Do not disable treeshaking (treeshake: false) in bundler config.',
  },
  {
    rule: 'bundler-eval-sourcemap',
    re: /\bsourcemap\s*:\s*['"][^'"]*eval[^'"]*['"]/u,
    message: 'Avoid eval-based sourcemaps in bundler config.',
  },
  {
    rule: 'bundler-strict-disabled',
    re: /\bstrict\s*:\s*false\b/u,
    message: 'Do not disable strict mode (strict: false) in bundler output.',
  },
  {
    rule: 'bundler-hardcoded-abs-path',
    re: /['"](?:\/Users\/|\/home\/|[A-Za-z]:\\)/u,
    message: 'Avoid hardcoded local filesystem paths in bundler config.',
  },
  {
    rule: 'bundler-deprecated-legal-comments',
    re: /\blegalComments\s*:/u,
    message: `Use comments: { legal: true, annotation: true, jsdoc: false } instead of deprecated legalComments (see ${ROLLDOWN_OUTPUT_HYGIENE_PR_URL}).`,
  },
]

// Matches Rolldown output blocks: `output: {` or `.generate({` / `.write({`.
const OUTPUT_BLOCK_START_RE =
  /(?:\boutput\s*:\s*|\.(?:generate|write)\s*\(\s*)\{/gu
const ASCII_CHARSET_RE = /\bcharset\s*:\s*['"]ascii['"]/u
const JSDOC_STRIP_RE = /\bcomments\s*:\s*false\b|\bjsdoc\s*:\s*false\b/u
const BANNER_COMPILE_HINT_RE =
  /(?<![A-Za-z0-9_$])banner\s*:[^,\n}]*allFunctionsCalledOnLoad/u
const STATIC_POST_BANNER_COMPILE_HINT_RE =
  /\bpostBanner\s*:\s*['"`][^'"`]*allFunctionsCalledOnLoad[^'"`]*['"`]/u
const CODE_SPLITTING_FALSE_RE = /\bcodeSplitting\s*:\s*false\b/u
const PROGRAMMATIC_ROLLDOWN_CALL_RE =
  /\b(?:await\s+)?(?:rolldown|createBundle)\s*\(/u
const FINALLY_CLOSE_RE = /\bfinally\s*\{[\s\S]*?\.close\s*\(/u

function checkCompileHintOptions(
  relFile: string,
  text: string,
  openBrace: number,
  block: string,
  violations: RolldownConfigViolation[],
): void {
  const bannerHit = BANNER_COMPILE_HINT_RE.exec(block)
  if (bannerHit) {
    violations.push({
      file: relFile,
      line: lineNumberAt(text, openBrace + bannerHit.index),
      rule: 'rolldown-compile-hint-in-banner',
      message: `Emit V8 explicit compile hints via \`output.postBanner\` (after minification), not \`output.banner\` (see ${ROLLDOWN_COMPILE_HINT_DOC_URL} and ${ROLLDOWN_COMPILE_HINT_ISSUE_URL}).`,
    })
  }
  const staticHint = STATIC_POST_BANNER_COMPILE_HINT_RE.exec(block)
  if (staticHint && !CODE_SPLITTING_FALSE_RE.test(block)) {
    violations.push({
      file: relFile,
      line: lineNumberAt(text, openBrace + staticHint.index),
      rule: 'rolldown-unscoped-compile-hint',
      message: `Scope \`output.postBanner\` V8 compile hints to startup chunks via a function (e.g. \`postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : '')\`) so lazy chunks are not eagerly compiled (see ${ROLLDOWN_COMPILE_HINT_DOC_URL}).`,
    })
  }
}

export function checkRolldownOutputHygieneText(
  relFile: string,
  text: string,
): RolldownConfigViolation[] {
  const violations: RolldownConfigViolation[] = []
  OUTPUT_BLOCK_START_RE.lastIndex = 0
  let match = OUTPUT_BLOCK_START_RE.exec(text)
  while (match !== null) {
    const openBrace = match.index + match[0].length - 1
    const closeBrace = findMatchingBrace(text, openBrace)
    if (closeBrace !== -1) {
      const block = text.slice(openBrace, closeBrace + 1)
      const line = lineNumberAt(text, openBrace)
      if (!ASCII_CHARSET_RE.test(block)) {
        violations.push({
          file: relFile,
          line,
          rule: 'rolldown-missing-ascii-charset',
          message: `Set \`charset: 'ascii'\` on Rolldown output so V8 loads single-byte Latin-1 scripts (see ${ROLLDOWN_OUTPUT_HYGIENE_PR_URL}).`,
        })
      }
      if (!JSDOC_STRIP_RE.test(block)) {
        violations.push({
          file: relFile,
          line,
          rule: 'rolldown-missing-jsdoc-strip',
          message: `Strip JSDoc on Rolldown output (\`comments: { legal: true, annotation: true, jsdoc: false }\` or \`comments: false\`; see ${ROLLDOWN_OUTPUT_HYGIENE_PR_URL}).`,
        })
      }
      checkCompileHintOptions(relFile, text, openBrace, block, violations)
      OUTPUT_BLOCK_START_RE.lastIndex = closeBrace + 1
    }
    match = OUTPUT_BLOCK_START_RE.exec(text)
  }
  const progMatch = PROGRAMMATIC_ROLLDOWN_CALL_RE.exec(text)
  if (progMatch && !FINALLY_CLOSE_RE.test(text)) {
    violations.push({
      file: relFile,
      line: lineNumberAt(text, progMatch.index),
      rule: 'rolldown-unclosed-bundle',
      message: `Close programmatic \`rolldown()\` handles inside \`try { ... } finally { await bundle.close() }\` (see ${ROLLDOWN_OUTPUT_HYGIENE_PR_URL}).`,
    })
  }
  if (
    DIRECT_CJS_CALLS_REQUIRED_FILES.has(relFile) &&
    !text.includes('directCjsCalls(')
  ) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'rolldown-missing-direct-cjs-calls',
      message: `${relFile} must enable directCjsCalls() by default for CommonJS interop.`,
    })
  }
  return violations
}

function isRolldownOutputConfigFile(relFile: string): boolean {
  const base = path.posix.basename(relFile)
  return (
    ROOT_BUNDLER_RE.test(base) ||
    CONFIG_BUNDLER_RE.test(relFile) ||
    (EXTRA_ROLLDOWN_FILES as readonly string[]).includes(relFile)
  )
}

export function checkRolldownConfigText(
  relFile: string,
  text: string,
  options: { rolldownVersion?: string } = {},
): RolldownConfigViolation[] {
  const violations: RolldownConfigViolation[] = []
  const isConfigFile = isRolldownOutputConfigFile(relFile)
  if (isConfigFile) {
    const lines = text.split('\n')
    for (let index = 0, { length } = lines; index < length; index += 1) {
      const trimmed = lines[index]!.trim()
      if (
        !trimmed ||
        trimmed.startsWith('//') ||
        trimmed.startsWith('*') ||
        trimmed.startsWith('/*')
      ) {
        continue
      }
      const prev = index > 0 ? lines[index - 1]!.trim() : ''
      for (const spec of RULES) {
        if (
          spec.rule === 'bundler-minified-output' &&
          /oxlint-disable-next-line\s+vowen\/no-minified-bundler-output\s+--\s+\S/u.test(
            prev,
          )
        ) {
          continue
        }
        if (spec.re.test(trimmed)) {
          violations.push({
            file: relFile,
            line: index + 1,
            rule: spec.rule,
            message: spec.message,
          })
        }
      }
    }
    if (!path.posix.basename(relFile).startsWith('rollup')) {
      violations.push(...checkRolldownOutputHygieneText(relFile, text))
    }
  }
  violations.push(...checkRolldownFilterRegexText(relFile, text, options))
  if (
    DIRECT_CJS_CALLS_REQUIRED_FILES.has(relFile) &&
    !text.includes('directCjsCalls(')
  ) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'rolldown-missing-direct-cjs-calls',
      message: `${relFile} must enable directCjsCalls() by default for CommonJS interop.`,
    })
  }
  return violations
}

function isRolldownPluginOrConfigName(name: string): boolean {
  return SOURCE_EXT_RE.test(name) && !TEST_EXT_RE.test(name)
}

function appendExtraRolldownFiles(rootDir: string, found: string[]): void {
  for (const rel of EXTRA_ROLLDOWN_FILES) {
    if (existsSync(path.resolve(rootDir, rel))) {
      found.push(rel)
    }
  }
}

function findBundlerFiles(rootDir: string): string[] {
  const found: string[] = []
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    for (const item of index.dirChildren.get('') ?? []) {
      if (ROOT_BUNDLER_RE.test(item.base)) {
        found.push(item.base)
      }
    }
    for (const dir of PLUGIN_DIRS) {
      const subDir = dir.split('/').slice(0, 2).join('/')
      const prefix = `${dir}/`
      for (const item of index.bySubDir.get(subDir) ?? []) {
        if (
          item.rel.startsWith(prefix) &&
          isRolldownPluginOrConfigName(item.base)
        ) {
          found.push(item.rel)
        }
      }
    }
    appendExtraRolldownFiles(rootDir, found)
    return [...new Set(found)].toSorted()
  }
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && ROOT_BUNDLER_RE.test(entry.name)) {
      found.push(entry.name)
    }
  }
  for (const dir of PLUGIN_DIRS) {
    const absDir = path.resolve(rootDir, dir)
    if (existsSync(absDir)) {
      collectFiles(rootDir, absDir, isRolldownPluginOrConfigName, found)
    }
  }
  appendExtraRolldownFiles(rootDir, found)
  return [...new Set(found)].toSorted()
}

function readRolldownVersion(rootDir: string): string | undefined {
  const pkgPath = path.resolve(rootDir, 'package.json')
  if (!existsSync(pkgPath)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readTextCached(rootDir, 'package.json')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    return parsed.devDependencies?.rolldown ?? parsed.dependencies?.rolldown
  } catch {
    return undefined
  }
}

export function checkRolldownConfig(
  rootDir = REPO_ROOT,
): RolldownConfigSummary {
  const files = findBundlerFiles(rootDir)
  const index = getActiveRepoFileIndex(rootDir)
  const rolldownVersion = readRolldownVersion(rootDir)
  const cleanScope = openCleanBlobScope(rootDir, index, 'rolldown-config-v5')
  const violations: RolldownConfigViolation[] = []
  for (const rel of files) {
    if (cleanScope?.isClean(rel)) {
      continue
    }
    const hits = checkRolldownConfigText(
      rel,
      readTextCached(rootDir, rel),
      rolldownVersion ? { rolldownVersion } : {},
    )
    if (hits.length === 0) {
      cleanScope?.markClean(rel)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckRolldownConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkRolldownConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Rolldown config & plugin check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Rolldown/Rollup bundler config and plugin filter regex hygiene (rolldown#12240)',
  help: 'Usage: node check-rolldown-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckRolldownConfigCli, meta)
}
