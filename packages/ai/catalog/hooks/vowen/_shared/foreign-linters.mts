/*
 * @file Shared foreign-linter detection — the single classifier consumed by
 *   the `no-other-linters-guard` hook (edit-time) and the
 *   `linters-are-oxlint-oxfmt-only` check, committed state. The vowen lints +
 *   formats with oxlint + oxfmt ONLY; foreign tools (ESLint, Prettier, Biome,
 *   dprint, rome) are blocked as configs and as package.json deps.
 *
 *   Host-test exemption: a package whose CODE TARGETS a foreign tool (e.g. an
 *   adapter that converts plugins into ESLint rules) legitimately needs that
 *   tool installed to integration-test against. Such a package declares the
 *   exemption explicitly in its package.json:
 *
 *     "vowen": { "hostTestDeps": ["eslint"] }
 *
 *   The allowance holds only while ALL of:
 *     1. the dep name is listed in `vowen.hostTestDeps`, exact match;
 *     2. the dep appears only in devDependencies / peerDependencies — a
 *        runtime `dependencies` / `optionalDependencies` entry ships the
 *        foreign tool to consumers and stays blocked;
 *     3. no package script invokes the tool's binary — running it makes it a
 *        lint/format gate, which is exactly what the vowen rule forbids.
 *   Foreign CONFIG FILES stay blocked unconditionally — host APIs used in
 *   tests (ESLint `RuleTester` / `Linter`, Babel programmatic transforms)
 *   need no config file.
 */

import path from 'node:path'

import { normalizePath } from './normalize-path.mts'

import { sortedStrings } from './sorted-by.mts'
import { DEP_FIELDS as DEPENDENCY_BLOCKS } from './dependency-spec-forms.mts'

// One whole-basename pattern per foreign linter/formatter config file shape.
// One regex per tool, rather than a single mega-alternation, keeps each
// pattern simple to read and sidesteps alternation-ordering churn. Sorted by
// tool name.
export const CONFIG_FILE_PATTERNS: readonly RegExp[] = [
  // biome.json / biome.jsonc
  /^biome\.jsonc?$/,
  // .dprint.json / .dprint.jsonc
  /^\.dprint\.jsonc?$/,
  // .eslintrc, optionally with an extension (.eslintrc.json, .eslintrc.cjs, …)
  /^\.eslintrc(?:\.[a-z]+)?$/,
  // eslint.config.{c,m}{j,t}s
  /^eslint\.config\.[cm]?[jt]s$/,
  // .prettierrc, optionally with an extension
  /^\.prettierrc(?:\.[a-z]+)?$/,
  // prettier.config.{c,m}{j,t}s
  /^prettier\.config\.[cm]?[jt]s$/,
]

export interface ForeignDepAudit {
  /**
   * Deps allowed under the `vowen.hostTestDeps` contract, sorted.
   */
  allowed: string[]
  /**
   * Deps that violate the rule, sorted by name, each with the reason.
   */
  blocked: ForeignDepFinding[]
}

export interface ForeignDepFinding {
  name: string
  reason: string
}

/**
 * Foreign config file by basename (biome.json, .eslintrc*, …).
 */
export function isForeignConfigFile(basename: string): boolean {
  return CONFIG_FILE_PATTERNS.some(pattern => pattern.test(basename))
}

// This function IS the foreign-linter detector; the tool names below are
// detection data, not config references, so each `no-eslint-biome-config-ref`
// match on a literal here is a false positive and is locally disabled.
export function isForeignToolPackage(name: string): boolean {
  if (
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    name === '@biomejs/biome' ||
    name === 'dprint' ||
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    name === 'eslint' ||
    name === 'prettier' ||
    name === 'rome'
  ) {
    return true
  }
  return (
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    name.startsWith('@eslint/') ||
    name.startsWith('@typescript-eslint/') ||
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    name.startsWith('eslint-config-') ||
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    name.startsWith('eslint-plugin-') ||
    name.startsWith('prettier-plugin-') ||
    /^@[^/]+\/eslint-/.test(name)
  )
}

export function isVendoredUpstream(filePath: string): boolean {
  const p = normalizePath(filePath)
  return (
    // A path segment that is exactly one of the vendored-tree dir names,
    // anchored at start or a "/" on the left and "/" or end on the right.
    /(?:^|\/)(?:external|third_party|upstream|vendor)(?:\/|$)/.test(p) ||
    // A path segment ending in "-upstream" (e.g. "acorn-upstream/").
    /(?:^|\/)[^/]+-upstream(?:\/|$)/.test(p)
  )
}

/**
 * Test-fixture trees (`test/fixtures/`, `tests/fixtures/`, any nested
 * `fixtures/` under a test dir) hold DATA — a fixture package.json that
 * declares eslint/prettier deps is simulating a foreign host for parser or
 * integration tests, not adopting the toolchain. Same doctrine as
 * `isVendoredUpstream`: exempt from the foreign-linter surface checks.
 */
export function isTestFixture(filePath: string): boolean {
  const p = normalizePath(filePath)
  // A "fixtures" segment that sits anywhere under a "test"/"tests" segment.
  return /(?:^|\/)tests?\/(?:[^/]+\/)*fixtures(?:\/|$)/.test(p)
}

/**
 * CLI binary a foreign package family runs as (eslint-plugin-* → eslint).
 */
export function foreignToolBinary(name: string): string {
  // Detection data, not a config reference.
  // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
  if (name === '@biomejs/biome') {
    // Detection data, not a config reference.
    // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
    return 'biome'
  }
  if (name === 'dprint') {
    return 'dprint'
  }
  if (name === 'prettier' || name.startsWith('prettier-plugin-')) {
    return 'prettier'
  }
  if (name === 'rome') {
    return 'rome'
  }
  // Every remaining foreign family is ESLint-adjacent (@eslint/*,
  // @typescript-eslint/*, eslint-config-*, eslint-plugin-*, @<scope>/eslint-*).
  // Detection data, not a config reference.
  // oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- detection
  return 'eslint'
}

/**
 * Command words of a package.json script value: the head token of each
 * `&&` / `||` / `;` / `|` segment, after env-var assignments, plus the tool
 * token behind runner indirection (`npx eslint`, `pnpm exec eslint`). Words
 * are reduced to their basename so `node_modules/.bin/eslint` reads as
 * `eslint`. Bare arguments, file paths, test names, are NOT command words —
 * `vitest run to-eslint.test.ts` yields only `vitest`.
 */
// Runners that execute the very next token (`npx eslint`).
const DIRECT_RUNNER_HEADS: ReadonlySet<string> = new Set([
  'bunx',
  'npx',
  'yarn',
])

// Runners that execute the token after a subcommand (`pnpm exec eslint`).
const EXEC_RUNNER_HEADS: ReadonlySet<string> = new Set(['bun', 'npm', 'pnpm'])

const EXEC_RUNNER_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'dlx',
  'exec',
  'x',
])

/**
 * The tool a runner head executes, `undefined` when the head is not a runner or
 * its target is a flag. The two runner shapes are disjoint, so at most one
 * matches: `npx <tool>` names the tool directly, `pnpm exec <tool>` puts a
 * subcommand in between.
 */
function runnerTargetWord(
  tokens: readonly string[],
  headIndex: number,
): string | undefined {
  const head = tokens[headIndex]!
  const next = tokens[headIndex + 1]
  if (DIRECT_RUNNER_HEADS.has(head) && next && !next.startsWith('-')) {
    return path.posix.basename(next)
  }
  const sub = tokens[headIndex + 2]
  if (
    EXEC_RUNNER_HEADS.has(head) &&
    next &&
    EXEC_RUNNER_SUBCOMMANDS.has(next) &&
    sub &&
    !sub.startsWith('-')
  ) {
    return path.posix.basename(sub)
  }
  return undefined
}

export function commandWords(script: string): string[] {
  const words: string[] = []
  // Split on shell logical operators (&&, ||) and separators (; |) to isolate individual command segments.
  const segmentList = script.split(/&&|\|\||[;|]/)
  for (let j = 0, { length: jlen } = segmentList; j < jlen; j += 1) {
    const tokens = segmentList[j]!.trim().split(/\s+/).filter(Boolean)
    let i = 0
    // Skip leading VAR=value env assignments.
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!)) {
      i += 1
    }
    const head = tokens[i]
    if (!head) {
      continue
    }
    words.push(path.posix.basename(head))
    // Runner indirection — surface the executed tool as a command word too.
    const target = runnerTargetWord(tokens, i)
    if (target) {
      words.push(target)
    }
  }
  return words
}

/**
 * Every foreign tool package the manifest declares, mapped to the dependency
 * blocks it appears in. A dep listed twice keeps both block names, so the
 * runtime-block refusal can quote them.
 */
function foreignDepBlocksByName(
  pkg: Record<string, unknown>,
): Map<string, string[]> {
  const blocksByName = new Map<string, string[]>()
  for (
    let blockIndex = 0, { length: blockCount } = DEPENDENCY_BLOCKS;
    blockIndex < blockCount;
    blockIndex += 1
  ) {
    const block = DEPENDENCY_BLOCKS[blockIndex]!
    const deps = pkg[block]
    if (deps === null || typeof deps !== 'object') {
      continue
    }
    const nameItems = Object.keys(deps as Record<string, unknown>)
    for (let i = 0, { length } = nameItems; i < length; i += 1) {
      const name = nameItems[i]!
      if (!isForeignToolPackage(name)) {
        continue
      }
      const existing = blocksByName.get(name)
      if (existing) {
        existing.push(block)
      } else {
        blocksByName.set(name, [block])
      }
    }
  }
  return blocksByName
}

/**
 * The names in `vowen.hostTestDeps`. A missing, non-object `vowen` or
 * non-array `hostTestDeps` claims nothing, so the set comes back empty and
 * every foreign dep is blocked.
 */
function hostTestDepNames(pkg: Record<string, unknown>): Set<string> {
  const vowen = pkg['vowen']
  const raw =
    vowen !== null && typeof vowen === 'object'
      ? (vowen as Record<string, unknown>)['hostTestDeps']
      : undefined
  return new Set(
    Array.isArray(raw)
      ? raw.filter((n): n is string => typeof n === 'string')
      : [],
  )
}

/**
 * Why one foreign dep fails the `vowen.hostTestDeps` contract, or `undefined`
 * when it satisfies all three conditions and is allowed. Checked in escalating
 * order: not claimed at all, claimed but shipped at runtime, claimed but run as
 * a gate.
 */
function foreignDepBlockReason(
  name: string,
  blocks: readonly string[],
  hostTestDeps: ReadonlySet<string>,
  scripts: Record<string, unknown>,
): string | undefined {
  if (!hostTestDeps.has(name)) {
    return 'not listed in `vowen.hostTestDeps`'
  }
  const runtimeBlocks = blocks.filter(
    b => b === 'dependencies' || b === 'optionalDependencies',
  )
  if (runtimeBlocks.length > 0) {
    return `listed in \`vowen.hostTestDeps\` but declared in \`${runtimeBlocks.join('`, `')}\` — host-test deps may only live in devDependencies/peerDependencies`
  }
  const binary = foreignToolBinary(name)
  const invokingScript = Object.entries(scripts).find(
    ([, value]) =>
      typeof value === 'string' && commandWords(value).includes(binary),
  )
  if (invokingScript) {
    return `listed in \`vowen.hostTestDeps\` but script \`${invokingScript[0]}\` invokes \`${binary}\` — a host-test dep must not run as a lint/format gate`
  }
  return undefined
}

/**
 * Audit a package.json's text for foreign linter/formatter deps under the
 * `vowen.hostTestDeps` contract (see @file). Fails open: unparseable JSON
 * yields an empty audit, better to under-block than brick a non-JSON edit.
 */
export function auditForeignDeps(jsonText: string): ForeignDepAudit {
  const empty: ForeignDepAudit = { allowed: [], blocked: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') {
    return empty
  }
  const pkg = parsed as Record<string, unknown>

  const blocksByName = foreignDepBlocksByName(pkg)
  if (blocksByName.size === 0) {
    return empty
  }
  const hostTestDeps = hostTestDepNames(pkg)
  const scripts =
    pkg['scripts'] && typeof pkg['scripts'] === 'object'
      ? (pkg['scripts'] as Record<string, unknown>)
      : {}

  const audit: ForeignDepAudit = { allowed: [], blocked: [] }
  const nameList = sortedStrings([...blocksByName.keys()])
  for (let i = 0, { length } = nameList; i < length; i += 1) {
    const name = nameList[i]!
    const reason = foreignDepBlockReason(
      name,
      blocksByName.get(name)!,
      hostTestDeps,
      scripts,
    )
    if (reason) {
      audit.blocked.push({ name, reason })
    } else {
      audit.allowed.push(name)
    }
  }
  return audit
}
