import { sharedVowenPrettierignorePath } from '../paths/util.mts'
/**
 * @file Shared oxfmt scope resolution for the vowen `lint` and `format`
 *   runners. Both MUST format the SAME file set, so the config picker, the
 *   `--ignore-path` resolver, and the oxfmt argv builder live here once. The
 *   hazard this prevents: a bare `oxfmt --write .` (no `--ignore-path`)
 *   reformats `.claude/`, the generated `.agents/` mirror, vendored trees, and
 *   the markdown the vowen lints with markdownlint — hundreds of files the gate
 *   never checks. Routing every oxfmt call through `buildOxfmtArgs` (which
 *   always threads `--ignore-path`) is what keeps `pnpm run format` and the
 *   lint gate in lock-step.
 */

import {
  GENERATED_HOOK_SHARED_BASENAMES,
  isAuthoredBuildSegment,
  isGeneratedSourcePath,
  NEVER_GATED_SEGMENTS,
} from '../constants/generated-globs.mts'

import { gitSync } from '../git/exec.mts'
import {
  TEMPLATE_PAYLOAD_IGNORES,
  templatePayloadLintPaths,
} from '../pack/template-payload-scope.mts'
import { normalizePath } from '../paths/normalize.mts'
import { escapeRegExp } from '../regexps/escape.mts'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'

import { isReadOnlyMirror } from '../fs/mirror/registry.mts'
import { readDistributedTestIgnores } from './distributed-test-ignores.mts'
import path from 'node:path'

// Two-file extends layout: `.config/<config>.json` is vowen-canonical
// byte-identical across the vowen, owned by the vowen sync.
// A repo with overrides ships `.config/repo/<config>.json` that uses
// `extends: ['../vowen/<config>.json']` + a small `overrides` block.
// Auto-discover: prefer the repo overlay if it exists, else the vowen
// canonical. Picks at invocation time — adding the overlay doesn't
// require touching scripts. The basename (oxlintrc.json / oxfmtrc.json)
// stays identical on both sides; only the directory differs.
export function pickConfig(
  basename: string,
  options?: { cwd?: string | undefined } | undefined,
): string {
  // `cwd` exists for tests: worker-thread pools can't process.chdir(), so a
  // fixture root is passed explicitly. Runtime callers omit it, repo root.
  const opts = { __proto__: null, ...options } as {
    cwd?: string | undefined
  }
  const base = opts.cwd ?? '.'
  const repoOverlay = path.join(base, '.config', 'repo', basename)
  if (existsSync(repoOverlay)) {
    return repoOverlay
  }
  const vowenConfig = path.join(base, '.config', 'vowen', basename)
  if (existsSync(vowenConfig)) {
    return vowenConfig
  }
  // Vowen's source checkout owns its canonical configs directly in `.config/`;
  // installed consumers receive the same files under `.config/vowen/`.
  const sourceConfig = path.join(base, '.config', basename)
  return existsSync(sourceConfig) ? sourceConfig : vowenConfig
}

// oxfmt accepts one ignore path. Combine canonical rules, distributed tests,
// and the repo overlay without treating subject ownership as distribution.
export const VOWEN_IGNORE_PATH = sharedVowenPrettierignorePath('.config')
let cachedIgnorePath: string | undefined
export function pickIgnorePath(
  options?: { cwd?: string | undefined } | undefined,
): string {
  // `cwd` exists for tests (worker-thread pools can't process.chdir());
  // explicit-cwd calls skip the cache so fixture roots never leak into the
  // runtime (cwd-less) resolution.
  const opts = { __proto__: null, ...options } as {
    cwd?: string | undefined
  }
  const base = opts.cwd ?? '.'
  const cacheable = opts.cwd === undefined
  if (cacheable && cachedIgnorePath !== undefined) {
    return cachedIgnorePath
  }
  const vowenIgnore = path.join(base, VOWEN_IGNORE_PATH)
  const repoOverlay = path.join(base, '.config', 'repo', '.prettierignore')
  const distributedTests = readDistributedTestIgnores(base)
  if (!existsSync(repoOverlay) && distributedTests.length === 0) {
    if (cacheable) {
      cachedIgnorePath = vowenIgnore
    }
    return vowenIgnore
  }
  let vowenBody = ''
  let repoBody = ''
  try {
    vowenBody = readFileSync(vowenIgnore, 'utf8')
  } catch {}
  try {
    repoBody = readFileSync(repoOverlay, 'utf8')
  } catch {}
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prettierignore-'))
  const combined = path.join(dir, '.prettierignore')
  writeFileSync(
    combined,
    `${vowenBody}\n${distributedTests.join('\n')}\n# --- .config/repo/.prettierignore (repo-specific verbatim trees) ---\n${repoBody}\n`,
    'utf8',
  )
  if (cacheable) {
    cachedIgnorePath = combined
  }
  return combined
}

/**
 * Extra ignores for the FORMAT payload pass only, on top of the shared
 * generated/vendored floor the oxlint payload pass uses.
 *
 * Markdown is markdownlint's, never oxfmt's. The canonical ignore list keeps
 * oxfmt off it by excluding `.claude/` wholesale, but the payload pass names
 * `template/base/universal/.claude` as a scope, which would hand oxfmt every
 * README, agent doc and rule file under it. Measured when that happened: oxfmt
 * reflowed a multi-line inline code span in `lint-parity-across-languages.md`
 * and dropped the continuation line's indentation, changing what the span
 * says.
 */
const PAYLOAD_FORMAT_ONLY_IGNORES: readonly string[] = ['**/*.md', '**/*.mdx']

let cachedPayloadIgnorePath: string | undefined

/**
 * Write the template-payload ignore FLOOR to a temp `.prettierignore` and
 * return its path.
 *
 * The canonical ignore list cannot be reused for the payload pass: its
 * `**`/``-anchored mirror globs are exactly what shadow
 * `template/base/universal/**` from a whole-tree run, which is the asymmetry
 * this exists to close. But the payload dirs still contain generated output —
 * rolldown hook bundles, `.d.ts`, vendored `wasm_exec.js` — and oxfmt accepts a
 * single `--ignore-path` and no ignore-pattern flag, so naming those dirs on
 * the command line with the canonical ignore file would reformat the bundles.
 * This floor is the same set the oxlint payload pass passes as
 * `--ignore-pattern` args.
 */
export function pickPayloadIgnorePath(): string {
  if (cachedPayloadIgnorePath) {
    return cachedPayloadIgnorePath
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-payloadignore-'))
  const floor = path.join(dir, '.prettierignore')
  writeFileSync(
    floor,
    `${[...TEMPLATE_PAYLOAD_IGNORES, ...PAYLOAD_FORMAT_ONLY_IGNORES].join('\n')}\n`,
    'utf8',
  )
  cachedPayloadIgnorePath = floor
  return floor
}

/**
 * Build oxfmt's argv for the template code-payload pass, or undefined where
 * there is no payload tree (every member repo — the pass is a no-op there).
 *
 * Mirrors the oxlint payload pass: same canonical config, payload ignore floor
 * instead of the canonical ignore list, the payload dirs as the scope.
 */
export function buildOxfmtPayloadArgs(
  options?:
    | {
        check?: boolean | undefined
        cwd?: string | undefined
      }
    | undefined,
): string[] | undefined {
  const opts = { __proto__: null, ...options } as {
    check?: boolean | undefined
    cwd?: string | undefined
  }
  const dirs = templatePayloadLintPaths()
  if (!dirs.length) {
    return undefined
  }
  return [
    '-c',
    pickConfig('oxfmtrc.json', { cwd: opts.cwd }),
    '--ignore-path',
    pickPayloadIgnorePath(),
    opts.check ? '--check' : '--write',
    '--no-error-on-unmatched-pattern',
    ...dirs,
  ]
}

// Build oxfmt's argv, for a spawn of `nodeModulesBinPath('oxfmt')`. The
// `--ignore-path` is non-negotiable — it is the whole reason this helper
// exists, so it is threaded unconditionally. `check: true` verifies without
// writing (the `format:check` script); otherwise oxfmt writes. `files` defaults
// to `['.']`, the whole scoped tree; explicit paths format just those. Pure +
// exported so the `--ignore-path` invariant is unit-testable without spawning a
// subprocess.
export function buildOxfmtArgs(
  options?:
    | {
        check?: boolean | undefined
        cwd?: string | undefined
        files?: readonly string[] | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    check?: boolean | undefined
    cwd?: string | undefined
    files?: readonly string[] | undefined
  }
  const files = opts.files?.length ? [...opts.files] : ['.']
  return [
    '-c',
    pickConfig('oxfmtrc.json', { cwd: opts.cwd }),
    '--ignore-path',
    pickIgnorePath({ cwd: opts.cwd }),
    opts.check ? '--check' : '--write',
    '--no-error-on-unmatched-pattern',
    ...files,
  ]
}

// Compile one anchored .prettierignore glob to a RegExp. The vowen ignore file
// is enforced to hold only `**/`-anchored globs
// (.vowen/scripts/check/prettierignore-globs-are-anchored.mts), so the dialect
// here is small: `**/` = zero or more leading segments, `**` = any run
// including `/`, `*` = one segment, everything else literal. A trailing `/**`
// therefore matches the whole subtree.
export function ignoreGlobToRegExp(glob: string): RegExp {
  let out = '^'
  for (let i = 0, { length } = glob; i < length; i += 1) {
    const c = glob[i]!
    if (c === '*') {
      if (glob.charCodeAt(i + 1) === 42 /* '*' */) {
        if (glob.charCodeAt(i + 2) === 47 /* '/' */) {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else {
      out += escapeRegExp(c)
    }
  }
  return new RegExp(`${out}$`)
}

/**
 * Non-comment, non-negation pattern lines of an ignore file body. Negations
 * (`!re-include`) are handled by the ordered file filter instead.
 */
export function parseIgnoreGlobs(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s.length > 0 && !s.startsWith('#') && !s.startsWith('!'))
}

// The GENERATED / VENDORED / dep-0 path segments — artifacts a bundler, codegen
// step, or upstream owns, never hand-written. These are dropped from the gate in
// EVERY scope, even under template/ (which otherwise stays gated as the
// vowen canon): the built bootstrap/vowen.mjs, the hook build's outputs,
// and the build/vendor/upstream trees live beside hand-written template sources
// but must never be format- or lint-gated.
// The MIRROR exclusions (.claude / .agents / **/vowen/**) are deliberately NOT
// here — template/ dogfoods those. Twin of the generated/vendored entries in
// .config/.prettierignore (+ .vowen/scripts/constants/generated-globs.mts).
export { NEVER_GATED_SEGMENTS } from '../constants/generated-globs.mts'

// Basenames the hook build EMITS into `.claude/hooks/vowen/shared/` — the
// rolldown packs, the three dispatch tables, and the dispatch manifest. `index.cjs` is the
// pre-v1.0.16 generated loader some members still carry at this depth.
// Matched by EXACT basename, never by the directory: `_shared/` is a
// hand-written library (the dispatcher sources, the hook helper modules) that
// the gate owns, and only these emitted files sit inside it. Twin of the
// `**`/`.claude/hooks/vowen/shared/*` entries in the vowen .gitignore block;
// the emitting paths themselves are owned by .vowen/scripts/paths.mts.
export { GENERATED_HOOK_SHARED_BASENAMES } from '../constants/generated-globs.mts'

/**
 * Whether `filePath` is an OUTPUT of the hook build: anything under the
 * exclusively generated `.claude/hooks/vowen/dist/` dir, or one of the
 * {@link GENERATED_HOOK_SHARED_BASENAMES} the build writes into the
 * hand-written `_shared/` library beside its own sources.
 */
export function isGeneratedHookArtifact(filePath: string): boolean {
  const segments = normalizePath(filePath).split('/')
  const { length } = segments
  // `hooks/vowen/dist/**` is exclusively rolldown output.
  for (let i = 2; i < length; i += 1) {
    if (
      segments[i] === 'dist' &&
      segments[i - 1] === 'vowen' &&
      segments[i - 2] === 'hooks'
    ) {
      return true
    }
  }
  if (
    length < 2 ||
    (segments[length - 2] !== 'shared' && segments[length - 2] !== '_shared')
  ) {
    return false
  }
  return GENERATED_HOOK_SHARED_BASENAMES.has(segments[length - 1]!)
}

/**
 * Whether `filePath` is a generated / vendored / dep-0 artifact that must never
 * be format- or lint-gated in any scope — the built dep-0 fetcher bundle, a
 * hook-build output ({@link isGeneratedHookArtifact}), a gh-aw `*.lock.yml`, a
 * `.d.ts` type declaration, or anything under a {@link NEVER_GATED_SEGMENTS}
 * directory. Applied BEFORE the `template/**` keep so those artifacts drop out
 * even inside the vowen canon.
 */
export function isNeverGated(filePath: string): boolean {
  const p = normalizePath(filePath)
  if (isGeneratedSourcePath(p)) {
    return true
  }
  // Anything under a `tmp/` directory: scratch a run left in the tree instead
  // of os.tmpdir(). It is gitignored vowen-wide, but the markdown lane walks
  // the filesystem rather than the index, so vowen-lib's `tmp/` held four
  // extracted npm package trees and `lint --all` failed the gate on a vendored
  // README nobody here wrote.
  // oxlint-disable-next-line vowen/require-regex-comment -- documented above
  if (/(?:^|\/)tmp\//.test(p)) {
    return true
  }
  // The rolldown-inlined dep-0 fetcher bundle (bootstrap/src/* IS gated).
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/(?:^|\/)bootstrap\/vowen\.mjs$/.test(p)) {
    return true
  }
  // A `.d.ts` / `.d.mts` / `.d.cts` type-declaration file, compiler output.
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/\.d\.[cm]?ts$/.test(p)) {
    return true
  }
  if (
    isGeneratedHookArtifact(p) ||
    p.endsWith('/hooks/vowen/index.cjs') ||
    p.endsWith('.lock.yml')
  ) {
    return true
  }
  // The OpenCode guard bridge, copied VERBATIM from its `.mts` source by
  // gen/harness-adapters.mts. Gating the copy would report violations at a path
  // nobody can fix — an edit there is overwritten on the next generate — and
  // would push someone toward "fixing" the artifact instead of the source. The
  // SOURCE is gated and passes; this is its output.
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/(?:^|\/)\.opencode\/plugins\/vowen-guards\.ts$/.test(p)) {
    return true
  }
  // The vowen linter + formatter configs, generated by sync-oxlint-rules.mts.
  // That script's own comment says its JSON output differs from oxfmt's, so a
  // plain format run dirties the synced mirror from a clean tree every time.
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/(?:^|\/)\.config\/vowen\/oxlint(?:\.config|rc)\.json$/.test(p)) {
    return true
  }
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/(?:^|\/)\.config\/vowen\/oxfmtrc\.json$/.test(p)) {
    return true
  }
  // The vowen-files registry, generated by emit-vowen-files.mts. Its JSON
  // output differs from oxfmt's (sorted keys, no trailing spaces), so a plain
  // format run dirties it from a clean tree every time — same shape as the
  // oxlint config above. The generator is the source of truth, not the
  // formatter.
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (
    /(?:^|\/)scripts\/repo\/commit-sync\/manifest\/vowen-files\.json$/.test(p)
  ) {
    return true
  }
  // The shipped dep-0 bootstrap seeds. Their SOURCE lives under
  // `scripts/repo/gen/bootstrap/src/` and is gated; these are rolldown output,
  // written read-only, so a format finding here has no fix an operator can
  // apply. Their `template/generated/` twin was already exempt by segment,
  // which left the shipped copy gated on its own — a red gate with no move.
  // Generated-artifact path, described above.
  // oxlint-disable-next-line vowen/require-regex-comment -- generated-artifact
  if (/(?:^|\/)scripts\/repo\/bootstrap\/[\w-]+\.mts$/.test(p)) {
    return true
  }
  const segments = p.split('/')
  return segments.some(
    (seg, index) =>
      NEVER_GATED_SEGMENTS.has(seg) && !isAuthoredBuildSegment(segments, index),
  )
}

/**
 * Filter a file list down to the paths the merged .prettierignore does NOT
 * exclude. oxfmt skips `--ignore-path` for files passed explicitly on the argv
 * (hit live: a member's staged pre-commit red-lit `.claude/skills/vowen/…`
 * sync payload that the ignore file excludes, wedging every payload
 * landing), so the staged/modified lanes must pre-filter. `template/**` is kept
 * — it exists only in the vowen, where it is the canonical SOURCE every
 * mirror is cut from, the one place those bytes stay gated — EXCEPT for
 * {@link isNeverGated} generated/vendored artifacts, which are dropped
 * everywhere (oxlint bypasses its own ignorePatterns for files passed
 * explicitly, so a staged/dogfood generated file would otherwise red-lint the
 * gate on bundler/vendored bytes the gate never owns).
 */
export function filterFormatIgnored(
  files: readonly string[],
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as {
    cwd?: string | undefined
  }
  let body = ''
  try {
    body = readFileSync(
      pickIgnorePath(opts.cwd ? { cwd: opts.cwd } : undefined),
      'utf8',
    )
  } catch {
    return files.filter(
      f => !isNeverGated(normalizePath(f)) && !isReadOnlyMirror(f),
    )
  }
  const patterns = body
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
  const rules = patterns.map(pattern => ({
    __proto__: null,
    negated: pattern.startsWith('!'),
    expression: ignoreGlobToRegExp(
      pattern.startsWith('!') ? pattern.slice(1) : pattern,
    ),
  }))
  return files.filter(f => {
    const unix = normalizePath(f)
    // Generated / vendored / dep-0 artifacts are never gated, in any scope.
    if (isNeverGated(unix)) {
      return false
    }
    // template/** stays gated, the canon every mirror is cut from.
    if (unix.startsWith('template/')) {
      return true
    }
    // A synced mirror is read-only, so a finding in one has no fix an
    // operator can apply: the write is refused, and editing it anyway forks the
    // file from its source. Its template twin above carries the finding. The
    // check is here rather than in isNeverGated so that predicate stays pure -
    // a mode read there would make every caller's answer depend on the disk.
    if (isReadOnlyMirror(f)) {
      return false
    }
    let ignored = false
    for (let i = 0, { length } = rules; i < length; i += 1) {
      const rule = rules[i]!
      if (rule.expression.test(unix)) {
        ignored = !rule.negated
      }
    }
    return !ignored
  })
}

// Newline-split `git` porcelain output with array args (no shell, no injection
// surface). Empty on a non-zero status so callers fail open to a broad scope.
function gitFiles(
  args: readonly string[],
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  const r = gitSync([...args], options ?? {})
  if (r.status !== 0 || typeof r.stdout !== 'string') {
    return []
  }
  return r.stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s.length > 0)
}

export function getAllFiles(
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  const result = gitSync(
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    options ?? {},
  )
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    throw new Error(
      'Cannot list lint scope. Where: git ls-files. Saw: no complete file list; wanted: all tracked and non-ignored untracked files. Fix: restore Git access and retry lint.',
    )
  }
  return parseNulDelimitedPaths(result.stdout)
}

export function parseNulDelimitedPaths(output: string): string[] {
  return output.split('\0').filter(file => file.length > 0)
}

/**
 * Paths STAGED for the next commit (Added/Copied/Modified/Renamed). The
 * pre-commit + `--staged` lanes across the vowen runners scope to exactly this
 * set so a lint/format/test run touches only what is being committed.
 */
export function getStagedFiles(
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  return gitFiles(
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    options,
  )
}

/**
 * Paths MODIFIED in the working tree vs HEAD (the local-dev `--modified`
 * scope) — same ACMR filter as {@link getStagedFiles}, rooted at HEAD.
 */
export function getModifiedFiles(
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  return gitFiles(
    ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'],
    options,
  )
}

/**
 * Paths a pushed COMMIT RANGE carries (the `--range` scope) — same ACMR filter
 * as {@link getModifiedFiles}, rooted at the range's base instead of HEAD.
 *
 * Rooting at the range is the whole point: the working tree a pre-push hook
 * runs in is a shared checkout that can also hold another session's untracked
 * WIP, and a HEAD-rooted or whole-tree scope lints bytes the push does not
 * carry — which blocks the push on someone else's unfinished file.
 */
export function getRangeFiles(
  range: string,
  options?: { cwd?: string | undefined } | undefined,
): string[] {
  return gitFiles(['diff', '--name-only', '--diff-filter=ACMR', range], options)
}
