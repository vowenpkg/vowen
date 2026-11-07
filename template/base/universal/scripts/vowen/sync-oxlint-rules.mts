#!/usr/bin/env node
import { writeScriptStdout } from './process/script-output.mts'
import {
  sharedTemplateBaseConfigKeelOxlintrcJsonPath,
  sharedTemplateBasePath,
} from './paths/util.mts'
import {
  sharedConfigKeelOxlintPluginPath,
  sharedConfigKeelOxlintrcJsonPath,
} from './paths/util.mts'
/*
 * @file Single source of truth for wiring keel `keel/*` oxlint rules. Each
 *   rule is its own directory `.config/vowen/oxlint-plugin/vowen/<id>/` (holding
 *   `index.mts` + `package.json` + `test/<id>.test.mts`, mirroring
 *   `.claude/hooks/vowen/<name>/`); that dir inventory is canonical and
 *   everything that references a rule by id is derived from it:
 *
 *   1. `.config/vowen/oxlint-plugin/index.mts` — the plugin's import list + `rules: {}`
 *      registry. Every rule dir gets a camelCase default import
 *      (`./vowen/<id>/index.mts`) and a kebab-id registry entry; both blocks
 *      are sorted by rule id. Only those two regions are rewritten — the file's
 *      `@file` doc, the `@type` JSDoc, the `meta` block, and `export default
 *      plugin` are left byte-for-byte.
 *   2. `.config/vowen/oxlintrc.json` — the top-level `rules` block. Every rule
 *      gets a `keel/<id>: "error"` activation, EXCEPT a rule whose existing
 *      value is an array (options and/or a deliberate severity override like
 *      `["warn"]`), which is preserved verbatim. Activations for rules no
 *      longer present are dropped. Non-socket rules, the `overrides` block
 *      which carries intentional per-path socket disables, `ignorePatterns`,
 *      and existing key ordering are all preserved — missing socket rules are
 *      spliced into the existing run of socket rules, alpha-sorted among
 *      themselves, and nothing else moves. Run modes:
 *
 *   - default (write): edit index.mts + oxlintrc.json in place.
 *   - `--check`: exit non-zero if either would change, no write. Used by the
 *     pre-commit hook + commit-cascade so a half-wired rule can't land. What
 *     this does NOT generate: per-rule test files. A rule without a
 *     `test/repo/{unit,integration}/lint-rules/<id>.test.mts` is reported (it's a coverage gap the
 *     author must fill); the body can't be auto-written. `--check` treats a
 *     missing test as a failure so the triad (rule + registration + test) stays
 *     complete. Underscore-prefixed dirs are private helpers, not rules —
 *     excluded from every derivation. Why a generator instead of hand-editing
 *     three places: rules drifted — a rule was present + imported but never
 *     activated in oxlintrc, so it sat silently dormant keel-wide. Deriving
 *     the wiring from the dir inventory makes "add a rule dir" the only manual
 *     step.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

// prefer-async-spawn: sync-required — this is a sequential CLI generator that
// formats its output inline before the drift comparison; no concurrency.
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { REPO_ROOT } from './paths.mts'
import { findRuleTests } from './lib/unit-test-scan.mts'
import { isMainModule } from './process/is-main-module.mts'
import { writeThroughMirrorLock } from './fs/mirror-lock.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const PLUGIN_DIR = sharedConfigKeelOxlintPluginPath(REPO_ROOT)
// Each rule is its own dir under the cascaded `keel/` tier (mirrors
// .claude/hooks/vowen/<name>/): keel/<id>/index.mts + keel/<id>/test/.
const KEEL_RULES_DIR = path.join(PLUGIN_DIR, 'keel')
const INDEX_PATH = path.join(PLUGIN_DIR, 'index.mts')
const OXLINTRC_PATH = sharedConfigKeelOxlintrcJsonPath(REPO_ROOT)
// The TEMPLATE-canonical mirrors of the two generated files. The keel
// dogfoods its own output, so `.config/vowen/` is a dir-mirror: template/base/universal/
// is the source, the live tree is a copy. Both must carry the same rule
// registration — the RuleTester imports the TEMPLATE plugin index (its
// PLUGIN_INDEX resolves under template/base/universal/), so a rule registered only in the
// live index is an UNKNOWN rule to the test → 0 findings (this misdiagnosed
// #198). Reconcile both here so template never lags live. Keel-only:
// members have no template/base/universal/, so these paths simply don't exist there.
const TEMPLATE_INDEX_PATH = path.join(
  REPO_ROOT,
  'template',
  'base',
  'universal',
  '.config',
  'keel',
  'oxlint-plugin',
  'index.mts',
)
const TEMPLATE_OXLINTRC_PATH =
  sharedTemplateBaseConfigKeelOxlintrcJsonPath(REPO_ROOT)
const KEEL_PREFIX = 'keel/'

// Run a generated source string through the format wrapper's pipe mode
// (stdin → stdout) so the regenerated text matches the committed,
// oxfmt-formatted style. Without this, the generator's own line-wrapping
// differs from oxfmt's, so a freshly regenerated index.mts/oxlintrc.json
// reports as drift on every run even when no rule changed (and a write
// commits a 100+-line reformat). Applied to BOTH the write path and the
// `--check` comparison so the two never diverge. Routed through
// `pnpm run format --stdin-filepath=<name>` — the package.json script owns
// the binary + config; no bare oxfmt invocation. `filename` only tells the
// parser which grammar to use (.mts vs .json); the file isn't read. On a
// failed pipe it WARNS LOUD and returns the input unchanged: the sync still
// completes, but the degrade is named — a silent fallback here once shipped
// an unformatted oxlintrc.json that bounced every push on the format gate
// until someone dug the cause out by hand.
export function formatViaOxfmt(
  source: string,
  filename: string,
  runner: typeof spawnSync = spawnSync,
): string {
  const result = runner(
    'pnpm',
    ['run', '--silent', 'format', `--stdin-filepath=${filename}`],
    { cwd: REPO_ROOT, input: source, encoding: 'utf8' },
  )
  // Wrapper layers (pnpm's `> script` banner, the Keel Firewall shim's
  // "Protected by …" header and "=== Keel Firewall ===" trailer) write
  // noise to the SAME stdout stream as the formatted text, on both ends —
  // strip known banner lines so they can never be written into a
  // regenerated source file.
  const BANNER_LINE_RE =
    /^(?:=+ *Keel Firewall *=+.*|>.*|Protected by Keel Firewall.*|\$ .*)$/
  const formatted = String(result.stdout ?? '')
    .split(/\r?\n/)
    .filter(line => !BANNER_LINE_RE.test(line))
    .join('\n')
  if (result.status !== 0 || !formatted) {
    const saw =
      result.status !== 0
        ? `format pipe exited ${result.status}`
        : 'format pipe produced no output'
    process.stderr.write(
      `[sync-oxlint-rules] WARNING: emitting UNFORMATTED ${filename}.\n` +
        `  What: the format pipe failed, so the regenerated file skips oxfmt.\n` +
        `  Where: pnpm run format --stdin-filepath=${filename}\n` +
        `  Saw: ${saw}; wanted: formatted output on stdout.\n` +
        `  Fix: run \`pnpm run format ${filename}\` by itself to see the real error,\n` +
        `  then re-run this sync — an unformatted write bounces every push on the\n` +
        `  format gate until regenerated through a working pipe.\n`,
    )
    return source
  }
  // oxfmt's stdin mode omits the trailing newline that its file mode (and the
  // committed files) keep; normalize to exactly one so the formatted output
  // matches on-disk style instead of introducing a no-final-newline drift.
  return `${formatted.replace(/\n+$/, '')}\n`
}

// Rules deliberately registered in the plugin but NOT activated at `error` in
// oxlintrc's top-level `rules` block. Keyed by rule id with a one-line reason
// so the generator skips activation without flagging drift. (Per-PATH disables
// live in oxlintrc's `overrides`, which this generator never touches.) Empty
// today — every rule file is active keel-wide. Add an entry (id → reason) to
// intentionally hold a rule dormant, e.g. one that depends on an oxlint engine
// feature not yet available at the catalog-pinned version.
const DORMANT_RULES: Readonly<Record<string, string>> = Object.assign(
  Object.create(null),
  {
    'no-lib-barrel-import':
      'gated until the keel-wide @fleet/lib[-stable]/errors → /errors/message migration completes; activating at error now red-walls the unmigrated keel repos (~967 sites). Flip active per-repo after each migrates.',
    'prefer-mirror-lock-write':
      'scoped via oxlintrc overrides to the modules that import _shared/mirror-lock.mts, not activated keel-wide — a top-level "error" would flag the ~87 legitimate non-mirror writeFileSync/copyFileSync call sites across scripts/vowen that have nothing to do with the cascade lock.',
  },
) as Record<string, string>

/**
 * Kebab-case rule id → camelCase import identifier.
 */
export function toCamel(id: string): string {
  return id.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase())
}

/**
 * Every rule id under keel/ (a rule = a dir holding index.mts; kebab-case, no
 * `_`-prefixed helper dirs), sorted.
 */
export function ruleIds(): string[] {
  return (
    readdirSync(KEEL_RULES_DIR, { withFileTypes: true })
      .filter(
        d =>
          d.isDirectory() &&
          !d.name.startsWith('_') &&
          existsSync(path.join(KEEL_RULES_DIR, d.name, 'index.mts')),
      )
      .map(d => d.name)
      // .map() already returns a fresh array, no shared mutation; .toSorted()
      // would trip keel/no-runtime-features-below-engine-floor in cascaded
      // Node-18 repos.
      // oxlint-disable-next-line unicorn/no-array-sort -- .map() already
      .sort()
  )
}

/**
 * Rule ids whose test is missing from the relocated home
 * `test/repo/{unit,integration}/lint-rules/<id>.test.mts`. Lint-rule tests are
 * NOT co-located in the cascaded `keel/<id>/test/` tree (they would ship to
 * members as dead weight the member vitest config excludes); they live under
 * `test/repo/` and run as vitest. See docs/vowen/agents.md/test-layout.md.
 *
 * Those tests are KEEL-ONLY, never cascaded. In a member repo the rules
 * are present but their tests live upstream — so only the keel (which
 * owns `template/base/universal/`) asserts test presence; a member always
 * returns [].
 */
export function rulesMissingTests(ids: readonly string[]): string[] {
  if (!existsSync(sharedTemplateBasePath(REPO_ROOT))) {
    return []
  }
  return ids.filter(id => !ruleHasSourceTest(REPO_ROOT, id))
}

/**
 * Replace the import run + `rules: {}` registry body in index.mts with blocks
 * derived from `ids`, leaving everything else untouched. Returns the new file
 * text, or the input unchanged if the regions can't be located (caller treats
 * an unchanged result as "no drift").
 */
export function rewriteIndex(source: string, ids: readonly string[]): string {
  // -- import run: the contiguous block of `import X from './vowen/<id>/index.mts'`
  // lines. Find first and last; replace the span between them (inclusive).
  const lines = source.split(/\r?\n/)
  const isRuleImport = (l: string): boolean =>
    /^import\s+\w+\s+from\s+'\.\/vowen\//.test(l)
  const firstImport = lines.findIndex(isRuleImport)
  let lastImport = -1
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (isRuleImport(lines[i]!)) {
      lastImport = i
      break
    }
  }
  if (firstImport === -1 || lastImport === -1) {
    return source
  }
  const importBlock = ids.map(
    id => `import ${toCamel(id)} from './vowen/${id}/index.mts'`,
  )
  const withImports = [
    ...lines.slice(0, firstImport),
    ...importBlock,
    ...lines.slice(lastImport + 1),
  ].join('\n')

  // -- registry body: between `rules: {` and its matching `},`. Each entry is
  // `    '<id>': <camel>,` (4-space indent inside the `rules: {` block). oxfmt
  // (printWidth 80) wraps an entry that would exceed the width onto two lines —
  // the value drops to a 6-space-indented continuation. Match that wrap here so
  // the generator's output is oxfmt-stable (otherwise the generator unwraps and
  // oxfmt rewraps every run, and both --check gates can't pass at once).
  const registryEntries = ids
    .map(id => {
      const oneLine = `    '${id}': ${toCamel(id)},`
      if (oneLine.length <= 80) {
        return oneLine
      }
      return `    '${id}':\n      ${toCamel(id)},`
    })
    .join('\n')
  return withImports.replace(
    // Splice the rules block: capture group 1 = `\n<indent>rules: {\n`, opening brace line;
    // `[\s\S]*?` = lazy-any — skips existing entries non-greedily;
    // capture group 2 = `\n<indent>},\n`, closing brace line with trailing newline.
    // Both captured delimiters are re-emitted verbatim; only the body between them is replaced.
    /(\n\s*rules:\s*\{\n)[\s\S]*?(\n\s*\},\n)/,
    (_m, open: string, close: string) => `${open}${registryEntries}${close}`,
  )
}

/**
 * The line span of oxlintrc's TOP-LEVEL `rules` block, brace-matched from its
 * opening line. Keel rule ids also appear in `overrides[].rules`, which are
 * intentional per-path disables a splice must never reach.
 */
export function findOxlintrcRulesBlockSpan(lines: readonly string[]): {
  closeIdx: number
  openIdx: number
} {
  const openIdx = lines.findIndex(l => /^\s{2}"rules":\s*\{\s*$/.test(l))
  if (openIdx === -1) {
    throw new Error(
      'sync-oxlint-rules: top-level `rules` block not found in oxlintrc.json',
    )
  }
  let depth = 0
  let closeIdx = -1
  for (let i = openIdx, { length } = lines; i < length; i += 1) {
    for (const ch of lines[i]!) {
      if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          closeIdx = i
          break
        }
      }
    }
    if (closeIdx !== -1) {
      break
    }
  }
  if (closeIdx === -1) {
    throw new Error(
      'sync-oxlint-rules: could not find end of top-level `rules` block in oxlintrc.json',
    )
  }
  return { closeIdx, openIdx }
}

/**
 * The bracket depth after `line`, counted from `depthIn`. An activation
 * carrying an options array spans several lines once oxfmt wraps it, so the
 * running depth is what says where the entry ends.
 */
export function countKeelEntryDepth(line: string, depthIn: number): number {
  let depth = depthIn
  for (const ch of line) {
    if (ch === '[' || ch === '{') {
      depth += 1
    } else if (ch === ']' || ch === '}') {
      depth -= 1
    }
  }
  return depth
}

/**
 * Every line index the keel/* activations own inside the top-level `rules`
 * block, plus each entry's ORIGINAL text keyed by rule id. An entry whose value
 * survives regen is re-emitted from that text rather than re-serialized, so its
 * formatting is preserved byte for byte and the caller's format spawn is
 * skipped. One entry carrying options was enough to lose that: `JSON.stringify`
 * prints it on one line, oxfmt expands it over four, and reconciling that
 * difference cost two `pnpm run format` spawns - about 28 seconds - per run.
 */
export function collectKeelActivationSpans(config: {
  closeIdx: number
  lines: readonly string[]
  openIdx: number
}): {
  rawEntryByKey: Map<string, string[]>
  socketLineIdx: number[]
} {
  const { closeIdx, lines, openIdx } = {
    __proto__: null,
    ...config,
  } as typeof config
  const rawEntryByKey = new Map<string, string[]>()
  const socketLineIdx: number[] = []
  for (let i = openIdx + 1; i < closeIdx; i += 1) {
    if (!lines[i]!.trimStart().startsWith(`"${KEEL_PREFIX}`)) {
      continue
    }
    const entryStart = i
    socketLineIdx.push(i)
    let entryDepth = countKeelEntryDepth(lines[i]!, 0)
    while (entryDepth > 0 && i + 1 < closeIdx) {
      i += 1
      socketLineIdx.push(i)
      entryDepth = countKeelEntryDepth(lines[i]!, entryDepth)
    }
    const entryKey = lines[entryStart]!.trimStart().match(/^"([^"]+)"/)?.[1]
    if (entryKey) {
      rawEntryByKey.set(entryKey, lines.slice(entryStart, i + 1))
    }
  }
  if (socketLineIdx.length === 0) {
    throw new Error(
      'sync-oxlint-rules: no keel/* activations found in oxlintrc.json `rules` block',
    )
  }
  return { rawEntryByKey, socketLineIdx }
}

/**
 * Throw unless the keel/* activations form one unbroken run. A foreign rule
 * that sneaked into the run would be spliced away, so bail loudly rather than
 * corrupt the file.
 */
export function assertKeelRunIsContiguous(
  socketLineIdx: readonly number[],
): void {
  const socketLineSet = new Set(socketLineIdx)
  const firstKeel = socketLineIdx[0]!
  const lastKeel = socketLineIdx[socketLineIdx.length - 1]!
  for (let i = firstKeel; i <= lastKeel; i += 1) {
    if (!socketLineSet.has(i)) {
      throw new Error(
        'sync-oxlint-rules: keel/* activations are not contiguous in oxlintrc.json; refusing to splice',
      )
    }
  }
}

/**
 * Reconcile the keel/* activations in oxlintrc's top-level `rules` block
 * against `ids`, by string-splicing so non-socket rules, ordering, and the rest
 * of the JSON stay byte-identical. The socket rules occupy a contiguous run
 * (they sort before eslint/import/typescript/unicorn); we replace that run with
 * the desired sorted set. Returns the new file text. Throws if the rules block
 * or socket run can't be located, a structural assumption broke.
 */
export function rewriteOxlintrc(
  source: string,
  ids: readonly string[],
): string {
  // .filter() already returns a fresh array, no shared mutation; .toSorted()
  // would trip keel/no-runtime-features-below-engine-floor in cascaded
  // Node-18 repos.
  // oxlint-disable-next-line unicorn/no-array-sort -- .filter() already returns
  const active = ids.filter(id => !(id in DORMANT_RULES)).sort()
  // Parse to recover any array-form (rule + options) configs we must preserve
  // verbatim rather than flatten to "error".
  const parsed = JSON.parse(source) as {
    rules?: Record<string, unknown> | undefined
  }
  const existing = parsed.rules ?? {}

  // Keel rule ids appear in TWO places: the top-level `rules` block
  // activations we manage, and the `overrides[].rules` blocks (intentional
  // per-path disables we must never touch). Scope the splice to the top-level
  // `rules` object, then claim only the socket-owned line spans inside it.
  const lines = source.split(/\r?\n/)
  const { closeIdx, openIdx } = findOxlintrcRulesBlockSpan(lines)
  const { rawEntryByKey, socketLineIdx } = collectKeelActivationSpans({
    closeIdx,
    lines,
    openIdx,
  })
  assertKeelRunIsContiguous(socketLineIdx)
  const firstKeel = socketLineIdx[0]!
  const lastKeel = socketLineIdx[socketLineIdx.length - 1]!
  const indent = lines[firstKeel]!.match(/^\s*/)?.[0] ?? '    '

  const renderValue = (val: unknown): string =>
    JSON.stringify(val === undefined ? 'error' : val)

  const newKeelLines = active.flatMap(id => {
    const key = `${KEEL_PREFIX}${id}`
    const prev = existing[key]
    const raw = rawEntryByKey.get(key)
    // An array value is preserved verbatim and `"error"` re-renders to itself,
    // so for both the original text already says what regen would say. Any
    // other string is a severity this pass normalizes to `"error"`, which IS a
    // content change and has to be re-rendered.
    if (raw && (Array.isArray(prev) || prev === 'error')) {
      const last = raw[raw.length - 1]!
      // The block's own last entry may have carried no trailing comma; every
      // emitted entry gets one, so an entry moving inward stays valid.
      return last.endsWith(',') ? raw : [...raw.slice(0, -1), `${last},`]
    }
    // Plain-string activations are normalized to "error"; an ARRAY-form value is
    // preserved verbatim. That array form is how a rule carries options AND how
    // a deliberate severity override survives regen — e.g.
    // `keel/no-required-in-options-bag` is pinned to `["warn"]` in oxlintrc:
    // its error-rollout was premature (114 legitimate *Options config-bag idioms
    // across the keel), so it warns pending incremental migration. Do not
    // flatten these back to "error".
    const value = Array.isArray(prev) ? prev : 'error'
    return [`${indent}${JSON.stringify(key)}: ${renderValue(value)},`]
  })

  return [
    ...lines.slice(0, firstKeel),
    ...newKeelLines,
    ...lines.slice(lastKeel + 1),
  ].join('\n')
}

interface ReconcileResult {
  readonly drifted: boolean
  readonly problem: string | undefined
}

// Regenerate one generated file (index.mts or oxlintrc.json) from the current
// rule ids. In --check mode reports drift without writing; otherwise writes.
// A non-existent path (e.g. the template mirror in a member repo) is a no-op.
// A `cascadeOwned` target (the LIVE copy of a cascaded mirror, chmod'd
// read-only by mirror-mode) is never written directly — the template write is
// the canonical edit and the next cascade propagates it, so a drifted live
// copy just reports drift for the cascade to fix.
export function reconcileGenerated(config: {
  readonly cascadeOwned?: boolean | undefined
  readonly filePath: string
  readonly ids: readonly string[]
  readonly rewrite: (source: string, ids: readonly string[]) => string
  readonly oxfmtName: string
  readonly label: string
  readonly check: boolean
}): ReconcileResult {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!existsSync(cfg.filePath)) {
    return { drifted: false, problem: undefined }
  }
  const current = readFileSync(cfg.filePath, 'utf8')
  const rewritten = cfg.rewrite(current, cfg.ids)
  // A rewrite that changed nothing needs no formatter. Each `formatViaOxfmt`
  // is a `pnpm run format` spawn costing ~14 seconds here - pnpm startup plus
  // the firewall shim - and four targets made this the slowest thing in the
  // cascade: 53s of a 54s check phase. A rule is added or removed rarely, so
  // the common run now spawns the formatter zero times.
  //
  // Safe because the target is format-gated: `current` came off disk already
  // oxfmt-clean, so formatting an identical string returns it unchanged. If a
  // hand edit ever left one unformatted, that is the format gate's finding to
  // report, not this generator's to silently repair.
  if (rewritten === current) {
    return { drifted: false, problem: undefined }
  }
  const next = formatViaOxfmt(rewritten, cfg.oxfmtName)
  if (current === next) {
    return { drifted: false, problem: undefined }
  }
  if (cfg.check) {
    return {
      drifted: true,
      problem: `${cfg.label} is out of sync with the plugin keel/ rules. Run \`pnpm run sync-oxlint-rules\`.`,
    }
  }
  if (cfg.cascadeOwned) {
    writeScriptStdout(
      `[sync-oxlint-rules] ${cfg.label} drifted — live mirror is cascade-owned; the template write lands it on the next cascade.\n`,
    )
    return { drifted: true, problem: undefined }
  }
  // The target can be a cascade-locked 0444 mirror; lift for the write.
  writeThroughMirrorLock(cfg.filePath, next)
  return { drifted: true, problem: undefined }
}

export function main(): number {
  const check = process.argv.includes('--check')
  const ids = ruleIds()

  let drift = false
  const problems: string[] = []

  // 1+2. index.mts + oxlintrc.json — LIVE and (keel-only) the TEMPLATE
  // mirror. Template must track live so the RuleTester (which imports the
  // template plugin index) sees every registered rule; see #198 / the
  // oxlint-ruletester-reads-template-index memory.
  const targets = [
    {
      cascadeOwned: true,
      filePath: INDEX_PATH,
      rewrite: rewriteIndex,
      oxfmtName: 'index.mts',
      label: '.config/vowen/oxlint-plugin/index.mts',
    },
    {
      cascadeOwned: true,
      filePath: OXLINTRC_PATH,
      rewrite: rewriteOxlintrc,
      oxfmtName: 'oxlintrc.json',
      label: '.config/vowen/oxlintrc.json',
    },
    {
      filePath: TEMPLATE_INDEX_PATH,
      rewrite: rewriteIndex,
      oxfmtName: 'index.mts',
      label: 'template/base/universal/.config/vowen/oxlint-plugin/index.mts',
    },
    {
      filePath: TEMPLATE_OXLINTRC_PATH,
      rewrite: rewriteOxlintrc,
      oxfmtName: 'oxlintrc.json',
      label: 'template/base/universal/.config/vowen/oxlintrc.json',
    },
  ]
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const target = targets[i]!
    const result = reconcileGenerated({ ...target, check, ids })
    if (result.drifted) {
      drift = true
    }
    if (result.problem) {
      problems.push(result.problem)
    }
  }

  // 3. test coverage, reported, never auto-written
  const missingTests = rulesMissingTests(ids)
  for (const id of missingTests) {
    problems.push(
      `rule '${id}' has no test/repo/{unit,integration}/lint-rules/${id}.test.mts — add one (the triad rule + registration + test must be complete; lint-rule tests live in test/repo/, never co-located).`,
    )
  }

  if (check) {
    if (problems.length > 0) {
      process.stderr.write(
        `[sync-oxlint-rules] ${problems.length} issue(s):\n${problems
          .map(p => `  - ${p}`)
          .join('\n')}\n`,
      )
      return 1
    }
    writeScriptStdout('[sync-oxlint-rules] rule wiring is in sync.\n')
    return 0
  }

  writeScriptStdout(
    drift
      ? '[sync-oxlint-rules] regenerated rule wiring.\n'
      : '[sync-oxlint-rules] no changes.\n',
  )
  if (missingTests.length > 0) {
    // Missing tests are a coverage gap; surface but don't fail the write path
    // the author may be mid-adding the rule. `--check` fails on them.
    process.stderr.write(
      `[sync-oxlint-rules] WARNING — ${missingTests.length} rule(s) missing a test:\n${missingTests
        .map(id => `  - ${id}`)
        .join('\n')}\n`,
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'derives oxlint plugin registration + oxlintrc activation from the rule dir inventory',
  help: `Usage: node scripts/vowen/sync-oxlint-rules.mts [flags]

  --check  exit non-zero if either generated file would change; no write`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */

export function ruleHasSourceTest(root: string, id: string): boolean {
  return findRuleTests(root, id).length > 0
}
