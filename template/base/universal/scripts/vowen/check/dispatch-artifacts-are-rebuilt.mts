#!/usr/bin/env node
/*
 * @file Compare built hook routing with a fresh dispatch-table generation.
 * Named tables take precedence over structural matches in minified bundles.
 * Ambiguous tables fail closed. The snapshot blob pin must match the bundle's
 * content hash. Missing generated artifacts use the portable dispatch path.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { SNAPSHOT_BUNDLE_PATH } from '../paths.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseSync } from 'rolldown/utils'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { computeSourceHash } from '../build/hook-snapshot.mts'
import {
  KEEL_HOOKS_DIR,
  generateDispatchTableSource,
} from '../gen/hook-dispatch.mts'
import type { TableVariant } from '../gen/hook-dispatch.mts'
import {
  DISPATCH_DIR,
  EXCLUDED_BUNDLE_PATH,
  HOOK_BUNDLE_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { hasKeelHookSource } from '../member/vowen-source-present.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const SNAPSHOT_BLOB_PIN_PATH = path.join(DISPATCH_DIR, 'snapshot-blob.path')

// The exact rebuild sequence, in order. Each step consumes the previous one's
// output, so a partial run leaves a later artifact serving older routing.
const REBUILD_SEQUENCE = [
  'node scripts/vowen/build/hook-bundle.mts',
  'node scripts/vowen/build/hook-snapshot.mts',
  'node scripts/vowen/build/snapshot-launcher.mts',
]

// One scan token matches EITHER a routing entry (`name: 'x', check: …, tools: …`)
// or an event key opening its array (`'PreToolUse': [`). The entry alternative
// comes first so an entry's own `tools: [` is consumed as part of the entry and
// never mistaken for an event key. `[^{}]` between name and tools keeps the
// match inside one entry object.
const ROUTING_TOKEN_RE =
  /name\s*:\s*["'`]([^"'`]+)["'`][^{}]{0,200}?tools\s*:\s*(\[[^\]]*\]|undefined|void ?0|null)|["'`]?([A-Za-z][A-Za-z0-9]*)["'`]?\s*:\s*\[/g

// Canonical `tools` value for an entry that declares no tool filter — the hook
// runs for every tool on its event.
const ALL_TOOLS = '*'

export interface DispatchRoutingEntry {
  readonly event: string
  readonly name: string
  readonly tools: string
}

export interface DispatchRoutingDiff {
  readonly changed: string[]
  readonly extra: string[]
  readonly missing: string[]
}

export type DispatchArtifactStatus = 'current' | 'no-table' | 'stale'

export interface DispatchArtifactVerdict {
  readonly diff: DispatchRoutingDiff
  readonly status: DispatchArtifactStatus
}

export type SnapshotBlobPinStatus = 'absent' | 'current' | 'stale'

export interface DispatchArtifactSpec {
  readonly artifactPath: string
  readonly moduleSuffix: string
  readonly variant: TableVariant
}

export interface DispatchScanResult {
  readonly failures: string[]
  readonly present: number
}

/**
 * The three built artifacts that inline a dispatch table, each paired with the
 * table variant it was built from and the `//#region` module marker rolldown
 * writes for that variant.
 */
export const DISPATCH_ARTIFACT_SPECS: readonly DispatchArtifactSpec[] = [
  {
    artifactPath: HOOK_BUNDLE_PATH,
    moduleSuffix: '_shared/dispatch-table.generated.mts',
    variant: 'full',
  },
  {
    artifactPath: SNAPSHOT_BUNDLE_PATH,
    moduleSuffix: '_shared/dispatch-table.snapshot.generated.mts',
    variant: 'snapshot',
  },
  {
    artifactPath: EXCLUDED_BUNDLE_PATH,
    moduleSuffix: '_shared/dispatch-table.excluded.generated.mts',
    variant: 'excluded',
  },
]

function dispatchStatementDeclaration(
  statement: ReturnType<typeof parseSync>['program']['body'][number],
) {
  return statement.type === 'ExportNamedDeclaration'
    ? statement.declaration
    : statement
}

type DispatchInitializer = Extract<
  ReturnType<typeof parseSync>['program']['body'][number],
  { type: 'VariableDeclaration' }
>['declarations'][number]['init']
type DispatchObject = Extract<
  NonNullable<DispatchInitializer>,
  { type: 'ObjectExpression' }
>
type DispatchProperty = DispatchObject['properties'][number]

function hasDispatchKey(node: DispatchProperty, name: string): boolean {
  if (node.type !== 'Property' || node.computed) {
    return false
  }
  return (
    (node.key.type === 'Identifier' && node.key.name === name) ||
    (node.key.type === 'Literal' && node.key.value === name)
  )
}

function objectHasDispatchEvent(initializer: DispatchInitializer): boolean {
  if (initializer?.type !== 'ObjectExpression') {
    return false
  }
  const event = initializer.properties.find(property =>
    hasDispatchKey(property, 'PreToolUse'),
  )
  if (event?.type !== 'Property' || event.value.type !== 'ArrayExpression') {
    return false
  }
  return event.value.elements.some(
    element =>
      element?.type === 'ObjectExpression' &&
      ['name', 'check', 'tools'].every(name =>
        element.properties.some(property => hasDispatchKey(property, name)),
      ),
  )
}

function unwrapDispatchInitializer(
  initializer: DispatchInitializer,
): DispatchInitializer {
  let current = initializer
  while (
    current?.type === 'TSAsExpression' ||
    current?.type === 'TSSatisfiesExpression'
  ) {
    current = current.expression
  }
  return current
}

function selectDispatchLiteral(
  named: string[],
  fallback: string[],
): string | undefined {
  if (named.length === 1) {
    return named[0]
  }
  return named.length === 0 && fallback.length === 1 ? fallback[0] : undefined
}

export function extractDispatchTableLiteral(text: string): string | undefined {
  const parsed = parseSync('dispatch.mts', text)
  if (parsed.errors.length > 0) {
    return undefined
  }
  const namedLiterals: string[] = []
  const fallbackLiterals: string[] = []
  for (const statement of parsed.program.body) {
    const declaration = dispatchStatementDeclaration(statement)
    if (declaration?.type !== 'VariableDeclaration') {
      continue
    }
    for (const binding of declaration.declarations) {
      const initializer = unwrapDispatchInitializer(binding.init)
      const namedTable =
        binding.id.type === 'Identifier' &&
        /^DISPATCH_TABLE(?:\$\d+)?$/u.test(binding.id.name)
      if (namedTable && initializer?.type !== 'ObjectExpression') {
        return undefined
      }
      if (
        initializer?.type !== 'ObjectExpression' ||
        (!namedTable && !objectHasDispatchEvent(initializer))
      ) {
        continue
      }
      const literal = text.slice(initializer.start, initializer.end)
      if (namedTable) {
        namedLiterals.push(literal)
      } else {
        fallbackLiterals.push(literal)
      }
    }
  }
  return selectDispatchLiteral(namedLiterals, fallbackLiterals)
}

/**
 * Normalize a parsed `tools` literal to one comparable string. Rolldown writes
 * `void 0` where the table source writes `undefined`; both mean "every tool".
 */
function canonicalToolList(literal: string): string {
  if (!literal.startsWith('[')) {
    return ALL_TOOLS
  }
  return (
    literal
      .slice(1, -1)
      .split(',')
      // Strip one leading OR one trailing quote character.
      .map(tool => tool.trim().replace(/^["'`]|["'`]$/g, ''))
      .filter(tool => tool.length > 0)
      .join(',')
  )
}

/**
 * The routing a dispatch table declares — one entry per, event, hook, tools.
 * Undefined when the text carries no `DISPATCH_TABLE` literal at all, which is
 * a different failure from an empty table.
 */
export function parseDispatchRouting(
  text: string,
): DispatchRoutingEntry[] | undefined {
  const literal = extractDispatchTableLiteral(text)
  if (literal === undefined) {
    return undefined
  }
  const entries: DispatchRoutingEntry[] = []
  let event = ''
  ROUTING_TOKEN_RE.lastIndex = 0
  let match = ROUTING_TOKEN_RE.exec(literal)
  while (match !== null) {
    if (match[3] === undefined) {
      entries.push({
        event,
        name: match[1]!,
        tools: canonicalToolList(match[2]!),
      })
    } else {
      event = match[3]
    }
    match = ROUTING_TOKEN_RE.exec(literal)
  }
  return entries
}

/**
 * Routing the artifact lacks (`missing`), routing it carries that the table no
 * longer declares (`extra`), and hooks whose tool filter drifted (`changed`).
 */
export function diffDispatchRouting(
  expected: readonly DispatchRoutingEntry[],
  actual: readonly DispatchRoutingEntry[],
): DispatchRoutingDiff {
  const expectedByKey = new Map(expected.map(e => [`${e.event}/${e.name}`, e]))
  const actualByKey = new Map(actual.map(e => [`${e.event}/${e.name}`, e]))
  const changed: string[] = []
  const extra: string[] = []
  const missing: string[] = []
  for (const [key, entry] of expectedByKey) {
    const found = actualByKey.get(key)
    if (!found) {
      missing.push(key)
    } else if (found.tools !== entry.tools) {
      changed.push(`${key} (tools ${found.tools} != ${entry.tools})`)
    }
  }
  for (const key of actualByKey.keys()) {
    if (!expectedByKey.has(key)) {
      extra.push(key)
    }
  }
  return { changed, extra, missing }
}

/**
 * Whether one built artifact's inlined routing matches the table it should have
 * been built from.
 */
export function compareDispatchArtifactRouting(config: {
  artifactText: string
  moduleSuffix: string
  tableSource: string
}): DispatchArtifactVerdict {
  const cfg = { __proto__: null, ...config } as typeof config
  const empty: DispatchRoutingDiff = { changed: [], extra: [], missing: [] }
  const actual = parseDispatchRouting(cfg.artifactText)
  if (actual === undefined) {
    return { diff: empty, status: 'no-table' }
  }
  const expected = parseDispatchRouting(cfg.tableSource) ?? []
  const diff = diffDispatchRouting(expected, actual)
  const drifted =
    diff.changed.length > 0 || diff.extra.length > 0 || diff.missing.length > 0
  return { diff, status: drifted ? 'stale' : 'current' }
}

/**
 * Whether `snapshot-blob.path` pins a blob built from the CURRENT snapshot
 * bundle. A pin naming an older blob that still exists is the dangerous state —
 * the launcher execs it and the session runs that blob's routing. A pin whose
 * blob is gone, the cache was reaped, is safe: the launcher fails open to
 * `index.cjs`, so it reports absent rather than stale.
 */
export function classifySnapshotBlobPin(config: {
  blobExists: boolean
  expectedHash: string
  pinnedBlobPath: string
}): SnapshotBlobPinStatus {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!cfg.blobExists) {
    return 'absent'
  }
  const pinned = path.basename(normalizePath(cfg.pinnedBlobPath.trim()))
  return pinned === `dispatch-${cfg.expectedHash}.blob` ? 'current' : 'stale'
}

function describeDiff(diff: DispatchRoutingDiff): string[] {
  const lines: string[] = []
  if (diff.missing.length) {
    lines.push(`         missing routing : ${diff.missing.join(', ')}`)
  }
  if (diff.extra.length) {
    lines.push(`         stale routing   : ${diff.extra.join(', ')}`)
  }
  if (diff.changed.length) {
    lines.push(`         changed routing : ${diff.changed.join(', ')}`)
  }
  return lines
}

function reportStale(failures: readonly string[]): void {
  logger.fail(
    '[dispatch-artifacts-are-rebuilt] a built dispatch artifact serves STALE routing.',
  )
  logger.error(failures.join('\n'))
  logger.error(
    `  Fix:   rebuild the chain, in order:\n` +
      REBUILD_SEQUENCE.map(cmd => `           ${cmd}`).join('\n') +
      `\n         Until that runs, hooks execute STALE routing while the source tree,\n` +
      `         dispatch-table-is-current, and the artifact you just rebuilt all look correct —\n` +
      `         the launcher prefers the pinned snapshot blob over every other path.`,
  )
}

/**
 * Read every present artifact and report the ones serving stale routing.
 * `tableSourceFor` is injected so a test can drive the whole scan over a
 * scratch tree without a real hook tree to regenerate from; `main()` passes
 * the live generator. Absent artifacts are skipped, never failed.
 */
export function scanDispatchArtifacts(config: {
  artifacts: readonly DispatchArtifactSpec[]
  repoRoot: string
  snapshotBlobPinPath: string
  snapshotBundlePath: string
  tableSourceFor: (variant: TableVariant) => string
}): DispatchScanResult {
  const cfg = { __proto__: null, ...config } as typeof config
  const failures: string[] = []
  let present = 0
  for (let i = 0, { length } = cfg.artifacts; i < length; i += 1) {
    const spec = cfg.artifacts[i]!
    // Gitignored generated output: absent means this tree never built it.
    if (!existsSync(spec.artifactPath)) {
      continue
    }
    present += 1
    const where = normalizePath(path.relative(cfg.repoRoot, spec.artifactPath))
    const verdict = compareDispatchArtifactRouting({
      artifactText: readFileSync(spec.artifactPath, 'utf8'),
      moduleSuffix: spec.moduleSuffix,
      tableSource: cfg.tableSourceFor(spec.variant),
    })
    if (verdict.status === 'no-table') {
      failures.push(
        `  Where: ${where}\n` +
          `  Saw:   no inlined ${spec.moduleSuffix} dispatch table in the artifact\n` +
          `         (wanted: the routing of a fresh regen over .claude/hooks/vowen/)`,
      )
      continue
    }
    if (verdict.status === 'stale') {
      failures.push(
        [
          `  Where: ${where}`,
          `  Saw:   routing that differs from a fresh regen over .claude/hooks/vowen/`,
          ...describeDiff(verdict.diff),
          `         (wanted: byte-for-byte the same set of event/hook/tools routes)`,
        ].join('\n'),
      )
    }
  }

  // Snapshot bundle -> blob -> sidecar. Only meaningful once both the snapshot
  // bundle and the launcher's pin exist; either absent means this host never
  // opted into the snapshot fast path.
  if (
    existsSync(cfg.snapshotBundlePath) &&
    existsSync(cfg.snapshotBlobPinPath)
  ) {
    const pinnedBlobPath = readFileSync(cfg.snapshotBlobPinPath, 'utf8').trim()
    const expectedHash = computeSourceHash(readFileSync(cfg.snapshotBundlePath))
    const pinStatus = classifySnapshotBlobPin({
      blobExists: pinnedBlobPath.length > 0 && existsSync(pinnedBlobPath),
      expectedHash,
      pinnedBlobPath,
    })
    if (pinStatus === 'stale') {
      present += 1
      failures.push(
        `  Where: ${normalizePath(path.relative(cfg.repoRoot, cfg.snapshotBlobPinPath))}\n` +
          `  Saw:   pins ${path.basename(normalizePath(pinnedBlobPath))}, an EXISTING blob built from a different snapshot bundle\n` +
          `         (wanted: dispatch-${expectedHash}.blob, the content key of the current keel-pack.snapshot.generated.cjs)`,
      )
    }
  }
  return { failures, present }
}

export function main(): number {
  const quiet = process.argv.includes('--quiet')
  // A bundle-only member has no per-hook SOURCE dirs, so a fresh regen would
  // render an EMPTY table and call the release-shipped bundle stale. The
  // artifacts are built and validated at the source repo.
  if (!hasKeelHookSource(REPO_ROOT)) {
    if (!quiet) {
      logger.log(
        '[dispatch-artifacts-are-rebuilt] no keel hook source (bundle-only) — artifacts validated at the source repo.',
      )
    }
    return 0
  }

  const { failures, present } = scanDispatchArtifacts({
    artifacts: DISPATCH_ARTIFACT_SPECS,
    repoRoot: REPO_ROOT,
    snapshotBlobPinPath: SNAPSHOT_BLOB_PIN_PATH,
    snapshotBundlePath: SNAPSHOT_BUNDLE_PATH,
    tableSourceFor: variant =>
      generateDispatchTableSource(KEEL_HOOKS_DIR, variant),
  })

  if (failures.length) {
    reportStale(failures)
    return 1
  }
  if (!quiet) {
    if (present === 0) {
      logger.log(
        '[dispatch-artifacts-are-rebuilt] no built dispatch artifacts here — nothing to verify.',
      )
    } else {
      debugNs(
        'keel:check',
        `[dispatch-artifacts-are-rebuilt] ${present} built dispatch artifact(s) carry the current routing.`,
      )
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every built dispatch artifact carries the current dispatch-table routing',
  help: `Usage: node scripts/vowen/check/dispatch-artifacts-are-rebuilt.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
