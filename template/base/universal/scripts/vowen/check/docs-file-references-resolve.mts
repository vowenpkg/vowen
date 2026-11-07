#!/usr/bin/env node
/**
 * @file Assertion: every repo-relative file path cited in this repo's markdown
 *   docs — `CLAUDE.md`, `README.md`, and `docs/**` `.md` files — exists in the
 *   working tree. A keel-wide audit (2026-07-28) found dead doc references to
 *   be the single most damaging doc-rot class: a release doc where every named
 *   script was fiction, architecture docs naming phantom test runners and
 *   config paths, a README describing a Go codebase that is Rust. A cited path
 *   nothing verifies rots silently, and a reader — human or agent — acts on the
 *   lie. This check makes a dead doc citation a mechanically-caught defect.
 *   LOCAL and OFFLINE — no gh, no network, no roster. It audits the CURRENT
 *   repo only, so when cascaded to members each repo checks its own docs on the
 *   normal check tier. Extraction is deliberately conservative — false
 *   positives kill a check like this. Candidates come from inline code spans
 *   and markdown link targets only, and a candidate counts as a repo path only
 *   when it contains a `/`, starts with a known repo tree or ends with a known
 *   code/config extension, and carries no
 *   placeholder/glob/env-var/URL/absolute/`..` shape (see
 *   {@link isRepoPathCandidate}). Trailing punctuation and a `:LINE` /
 *   `:LINE:COL` suffix are stripped before the existence test, and a path
 *   naming an existing DIRECTORY passes. Escape hatches: a doc line containing
 *   `docs-refs-ignore` is skipped entirely, and {@link ALLOWLIST} holds
 *   legitimately-absent example paths. Scope, deliberately: `.claude/skills`
 *   and `.claude/commands` bodies are OUT of scope for now —
 *   doc-references-resolve owns their `node <script>` refs, and the audit's
 *   known broken skill-file citations wait on widening this scan set after the
 *   docs backlog burns down. Report mode for now (concise warning, exit 0): the
 *   keel carries a known-open backlog — keel-packageurl-js
 *   `docs/release.md`, the keel-sdk-js and keel-registry architecture docs,
 *   keel-cli's build guide, the depsight READMEs — so a hard gate would
 *   false-block every push today. Declared public hubs receive strict README
 *   navigation and Markdown target/fragment checks. Legacy citations stay in
 *   report mode until the keel burns down its existing backlog.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  documentHeadings,
  htmlAttributeValues,
  parseMarkdown,
  walkMarkdown as walkMarkdownAst,
} from '../lib/markdown-ast.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

// Legacy references report until the keel docs burn-down (see @file).
const MODE: 'report' | 'strict' = 'report'

/**
 * Exact normalized paths that are legitimately absent — documented examples,
 * paths a doc names on purpose about another state of the tree. Prefer the
 * per-line `docs-refs-ignore` marker for one-off cases; an entry here is a
 * repo-wide exemption and should carry a comment saying why.
 */
export const ALLOWLIST: readonly string[] = []

// A candidate starting with one of these trees is repo-path-shaped even
// without a recognizable extension (e.g. a cited directory).
const KNOWN_PREFIXES: readonly string[] = [
  '.claude/',
  '.config/',
  '.github/',
  'crates/',
  'docs/',
  'packages/',
  'scripts/',
  'src/',
  'template/',
  'test/',
]

// A candidate ending with one of these is repo-path-shaped even outside the
// known trees (e.g. `lib/utils.mts`, `vitest.config.mts` under a subdir).
const KNOWN_EXTENSIONS: readonly string[] = [
  '.cjs',
  '.js',
  '.json',
  '.lock',
  '.md',
  '.mjs',
  '.mts',
  '.py',
  '.rs',
  '.sh',
  '.toml',
  '.ts',
  '.yaml',
  '.yml',
]

// Shapes that mark a candidate as NOT a literal repo path: placeholders
// (`<name>`), globs (`*`), brace sets (`{a,b}`), env vars (`$VAR`), shell
// substitution (`(`), or embedded whitespace.
const EXCLUDED_CHARS_RE = /[<>*{}$( ]/
// Generic placeholders match complete path segments, with an optional file extension.
const GENERIC_PLACEHOLDER_RE =
  /(?:^|\/)(?:helpers\/example|path\/to\/file|path\/to\/thing)(?:\.[a-z0-9]+)?$/i

// A doc line carrying this marker is exempt end-to-end (the escape hatch for
// prose that must cite a nonexistent path, e.g. a rename plan).
const IGNORE_MARKER = 'docs-refs-ignore'

// Inline code span (single-backtick, single-line) and markdown link target.
const INLINE_CODE_RE = /`([^`\n]+)`/g
const LINK_TARGET_RE = /\]\(([^()\s]+)[^()]*\)/g

// Trailing prose punctuation to shave off a candidate before testing it.
const TRAILING_PUNCT_RE = /[:,.;!?)\]'"]+$/
// A `path:LINE` / `path:LINE:COL` citation suffix.
const LINE_SUFFIX_RE = /(?::\d+){1,2}$/

/**
 * Shave citation decoration off a raw candidate: trailing prose punctuation
 * first, then a `:LINE` / `:LINE:COL` suffix. Pure; exported for tests.
 */
export function normalizeCandidate(raw: string): string {
  return raw.trim().replace(TRAILING_PUNCT_RE, '').replace(LINE_SUFFIX_RE, '')
}

/**
 * True when a candidate cannot be a repo-relative path at all: no `/`, a
 * placeholder/glob/env/space shape, absolute, `~`-rooted, a URL, or a git
 * remote. Pure; exported for tests.
 */
export function hasNonPathSyntax(candidate: string): boolean {
  return (
    !candidate.includes('/') ||
    GENERIC_PLACEHOLDER_RE.test(candidate) ||
    EXCLUDED_CHARS_RE.test(candidate) ||
    candidate.startsWith('/') ||
    candidate.startsWith('~') ||
    candidate.startsWith('http') ||
    candidate.startsWith('git@')
  )
}

const SHARED_MODULE_PREFIXES: readonly string[] = ['process/', 'paths.mts']

/**
 * Resolve unrooted shared script-module references only at known paths.
 */
export function resolveSharedModuleReference(
  candidate: string,
  existsFn: (relPath: string) => boolean,
): string | undefined {
  let known = false
  for (let i = 0, { length } = SHARED_MODULE_PREFIXES; i < length; i += 1) {
    if (candidate.startsWith(SHARED_MODULE_PREFIXES[i]!)) {
      known = true
      break
    }
  }
  if (!known) {
    return undefined
  }
  const roots = ['scripts/vowen/', 'template/base/universal/scripts/vowen/']
  for (let i = 0, { length } = roots; i < length; i += 1) {
    const resolved = `${roots[i]}${candidate}`
    if (existsFn(resolved)) {
      return resolved
    }
  }
  return undefined
}

/**
 * True when a candidate is path-shaped but names a tree this check will not
 * stand behind: a BARE tree name (`src/` in prose is a convention mention, not
 * a citation of this repo's tree), a dot-tree other than
 * `.github`/`.claude`/`.config` (`.git/index.lock` is runtime state, never in
 * the tree), or a `..` segment escaping the repo. Pure; exported for tests.
 */
export function citesExcludedTree(candidate: string): boolean {
  if (KNOWN_PREFIXES.includes(candidate)) {
    return true
  }
  if (
    candidate.startsWith('.') &&
    !candidate.startsWith('.github/') &&
    !candidate.startsWith('.claude/') &&
    !candidate.startsWith('.config/')
  ) {
    return true
  }
  const segments = candidate.split('/')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    if (segments[i] === '..') {
      return true
    }
  }
  return false
}

/**
 * True when a candidate is rooted in a known repo tree or ends in a known
 * code/config extension — the two shapes that make it a citation of THIS
 * repo's tree. Pure; exported for tests.
 */
export function matchesKnownRepoTree(candidate: string): boolean {
  for (let i = 0, { length } = KNOWN_PREFIXES; i < length; i += 1) {
    if (candidate.startsWith(KNOWN_PREFIXES[i]!)) {
      return true
    }
  }
  for (let i = 0, { length } = KNOWN_EXTENSIONS; i < length; i += 1) {
    if (candidate.endsWith(KNOWN_EXTENSIONS[i]!)) {
      return true
    }
  }
  return false
}

/**
 * True when a NORMALIZED candidate is a literal repo-relative path this check
 * stands behind. Pure; exported for tests.
 */
export function isRepoPathCandidate(candidate: string): boolean {
  return (
    !hasNonPathSyntax(candidate) &&
    !citesExcludedTree(candidate) &&
    matchesKnownRepoTree(candidate)
  )
}

/**
 * Every citation candidate in a markdown body: inline code spans and link
 * targets (fragment stripped), from every line NOT carrying the
 * `docs-refs-ignore` marker. Raw strings — classification and normalization
 * happen in {@link classifyCandidates}. Pure; exported for tests.
 */
export function extractCandidates(markdownText: string): string[] {
  const out: string[] = []
  const lines = markdownText.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.includes(IGNORE_MARKER)) {
      continue
    }
    INLINE_CODE_RE.lastIndex = 0
    let m = INLINE_CODE_RE.exec(line)
    while (m !== null) {
      out.push(m[1]!)
      m = INLINE_CODE_RE.exec(line)
    }
    LINK_TARGET_RE.lastIndex = 0
    m = LINK_TARGET_RE.exec(line)
    while (m !== null) {
      const target = m[1]!.replace(/#.*$/, '')
      if (target !== '') {
        out.push(target)
      }
      m = LINK_TARGET_RE.exec(line)
    }
  }
  return out
}

/**
 * One dead reference: the candidate as it appeared in the doc and the
 * normalized repo-relative path that failed the existence test.
 */
export interface DocRefFinding {
  readonly raw: string
  readonly path: string
}

/**
 * The dead references among a candidate list: normalize each, keep only
 * repo-path-shaped ones, drop allowlisted paths, and report the ones the
 * injected existence predicate rejects (the real predicate is `existsSync`
 * under the repo root, so an existing directory passes too). Deduplicated by
 * normalized path. Pure — the predicate is injected so tests never touch the
 * filesystem; exported for tests.
 */
export function classifyCandidates(
  candidates: readonly string[],
  existsFn: (relPath: string) => boolean,
  allowlist: readonly string[] = ALLOWLIST,
): DocRefFinding[] {
  const out: DocRefFinding[] = []
  const seen = new Set<string>()
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const raw = candidates[i]!
    const rel = normalizeCandidate(raw)
    if (!isRepoPathCandidate(rel)) {
      continue
    }
    if (seen.has(rel)) {
      continue
    }
    seen.add(rel)
    if (allowlist.includes(rel)) {
      continue
    }
    if (existsFn(rel)) {
      continue
    }
    if (!rel.startsWith('scripts/') && !rel.startsWith('template/')) {
      if (resolveSharedModuleReference(rel, existsFn) !== undefined) {
        continue
      }
    }
    out.push({ raw, path: rel })
  }
  return out
}

// Recursively collect `.md` files, skipping node_modules and dot-entries
// (the scan set's only dot-trees are the two root files handled separately).
function walkMarkdown(dir: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const name = entries[i]!
    if (name === 'node_modules' || name.startsWith('.')) {
      continue
    }
    const abs = path.join(dir, name)
    let isDir = false
    try {
      isDir = statSync(abs).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      walkMarkdown(abs, out)
    } else if (name.endsWith('.md')) {
      out.push(abs)
    }
  }
}

/**
 * The absolute paths of the docs in scope: root `AGENTS.md` and `README.md`
 * when present, plus every `.md` under `docs/`. Exported for tests.
 */
export function collectDocPaths(repoRoot: string): string[] {
  const out: string[] = []
  const roots = ['AGENTS.md', 'README.md']
  for (let i = 0, { length } = roots; i < length; i += 1) {
    const abs = path.join(repoRoot, roots[i]!)
    if (existsSync(abs)) {
      out.push(abs)
    }
  }
  walkMarkdown(path.join(repoRoot, 'docs'), out)
  return out
}

export interface DocsReferenceResult {
  readonly data: {
    readonly findings: Array<{
      readonly doc: string
      readonly finding: DocRefFinding
    }>
  }
}

interface DeclaredDocSurface {
  readonly check?: string | undefined
  readonly generate?: string | undefined
  readonly hub: string
  readonly sources?: readonly string[] | undefined
}

function readDeclaredDocSurfaces(repoRoot: string): DeclaredDocSurface[] {
  const configPath = path.join(repoRoot, '.config/repo/keel.json')
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
    if (!isPlainObject(parsed) || !isPlainObject(parsed['docs'])) {
      return []
    }
    const surfaces = parsed['docs']['surfaces']
    if (!Array.isArray(surfaces)) {
      return []
    }
    const declared: DeclaredDocSurface[] = []
    for (const surface of surfaces) {
      if (isPlainObject(surface) && typeof surface['hub'] === 'string') {
        const value: {
          check?: string | undefined
          generate?: string | undefined
          hub: string
          sources?: readonly string[] | undefined
        } = { hub: surface['hub'] }
        if (typeof surface['generate'] === 'string') {
          value.generate = surface['generate']
        }
        if (typeof surface['check'] === 'string') {
          value.check = surface['check']
        }
        if (Array.isArray(surface['sources'])) {
          value.sources = surface['sources'].filter(
            (source): source is string => typeof source === 'string',
          )
        }
        declared.push(value)
      }
    }
    return declared
  } catch {
    return []
  }
}

export function declaredDocumentationChecks(repoRoot: string): string[] {
  const checks = new Set<string>()
  for (const surface of readDeclaredDocSurfaces(repoRoot)) {
    if (surface.check !== undefined) {
      checks.add(surface.check)
    }
  }
  return Array.from(checks).toSorted()
}

export function markdownLinkTargets(markdown: string): string[] {
  const targets: string[] = []
  const root = parseMarkdown(markdown)
  const definitions = new Map<string, string>()
  for (const node of root.children) {
    if (node.type === 'definition') {
      definitions.set(node.identifier, node.url)
    }
  }
  for (const node of walkMarkdownAst(root)) {
    if ((node.type === 'image' || node.type === 'link') && node.url !== '') {
      targets.push(node.url)
    } else if (
      node.type === 'imageReference' ||
      node.type === 'linkReference'
    ) {
      const target = definitions.get(node.identifier)
      if (target !== undefined) {
        targets.push(target)
      }
    }
  }
  return targets
}

export function markdownHeadingIds(markdown: string): Set<string> {
  const ids = new Set<string>()
  const counts = new Map<string, number>()
  for (const heading of documentHeadings(markdown)) {
    const base = heading.text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
    const count = counts.get(base) ?? 0
    counts.set(base, count + 1)
    ids.add(count === 0 ? base : `${base}-${count}`)
  }
  return ids
}

function markdownExplicitAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>()
  for (const node of walkMarkdownAst(parseMarkdown(markdown))) {
    if (node.type !== 'html') {
      continue
    }
    for (const attribute of htmlAttributeValues(
      node.value,
      (name, _value) => name === 'id' || name === 'name',
    )) {
      anchors.add(attribute.value)
    }
  }
  return anchors
}

function extractReadmeDocumentationLinks(repoRoot: string): string[] {
  let readme: string
  try {
    readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8')
  } catch {
    return []
  }
  const headings = documentHeadings(readme)
  const usageIndex = headings.findIndex(
    heading => heading.depth === 2 && heading.text === 'Usage',
  )
  const documentationIndex = headings.findIndex(
    (heading, index) =>
      usageIndex >= 0 &&
      index > usageIndex &&
      heading.depth === 3 &&
      heading.text === 'Documentation' &&
      !headings.slice(usageIndex + 1, index).some(item => item.depth <= 2),
  )
  if (documentationIndex === -1) {
    return []
  }
  const start = headings[documentationIndex]!.line
  const nextHeading = headings
    .slice(documentationIndex + 1)
    .find(heading => heading.depth <= 3)
  const lines = readme.split(/\r?\n/)
  return markdownLinkTargets(
    lines.slice(start + 1, nextHeading?.line ?? lines.length).join('\n'),
  )
}

function readPackageScripts(repoRoot: string): Record<string, unknown> {
  try {
    const packageJson: unknown = JSON.parse(
      readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    )
    if (isPlainObject(packageJson) && isPlainObject(packageJson['scripts'])) {
      return packageJson['scripts']
    }
  } catch {
    return {}
  }
  return {}
}

type DeclaredHubFinding = {
  readonly doc: string
  readonly finding: DocRefFinding
}

export function declaredHubFindings(repoRoot: string): DeclaredHubFinding[] {
  const surfaces = readDeclaredDocSurfaces(repoRoot)
  if (!isReadableFile(path.join(repoRoot, 'README.md'))) {
    return surfaces.length === 0 ? [] : [missingHubReadmeFinding()]
  }
  const links = extractReadmeDocumentationLinks(repoRoot)
  const scripts = readPackageScripts(repoRoot)
  const findings: DeclaredHubFinding[] = []
  for (const surface of surfaces) {
    findings.push(...validateDeclaredScripts(surface, scripts))
    findings.push(...validateDeclaredSources(repoRoot, surface))
    findings.push(...validateDeclaredHub(repoRoot, surface, links))
  }
  return findings
}

function isReadableFile(filePath: string): boolean {
  try {
    readFileSync(filePath, 'utf8')
    return true
  } catch {
    return false
  }
}

function missingHubReadmeFinding(): DeclaredHubFinding {
  return {
    doc: '.config/repo/keel.json',
    finding: { raw: 'README.md', path: 'README.md' },
  }
}

function validateDeclaredScripts(
  surface: DeclaredDocSurface,
  scripts: Record<string, unknown>,
): DeclaredHubFinding[] {
  const findings: DeclaredHubFinding[] = []
  for (const script of [surface.generate, surface.check]) {
    if (script !== undefined && !Object.hasOwn(scripts, script)) {
      findings.push({
        doc: '.config/repo/keel.json',
        finding: { raw: script, path: `package.json#scripts.${script}` },
      })
    }
  }
  return findings
}

function validateDeclaredSources(
  repoRoot: string,
  surface: DeclaredDocSurface,
): DeclaredHubFinding[] {
  const findings: DeclaredHubFinding[] = []
  for (const source of surface.sources ?? []) {
    const sourcePath = path.resolve(repoRoot, source)
    const sourceRelative = path.relative(repoRoot, sourcePath)
    if (
      sourceRelative.startsWith('..') ||
      path.isAbsolute(sourceRelative) ||
      !existsSync(sourcePath)
    ) {
      findings.push({
        doc: '.config/repo/keel.json',
        finding: { raw: source, path: sourceRelative },
      })
    }
  }
  return findings
}

function validateDeclaredHub(
  repoRoot: string,
  surface: DeclaredDocSurface,
  links: readonly string[],
): DeclaredHubFinding[] {
  const findings: DeclaredHubFinding[] = []
  if (!links.includes(surface.hub)) {
    findings.push({
      doc: 'README.md',
      finding: { raw: surface.hub, path: 'README.md#Documentation' },
    })
  }
  if (/^https:\/\//iu.test(surface.hub)) {
    return findings
  }
  const hubPath = path.resolve(repoRoot, surface.hub)
  const hubRelative = path.relative(repoRoot, hubPath)
  if (hubRelative.startsWith('..') || path.isAbsolute(hubRelative)) {
    findings.push({
      doc: '.config/repo/keel.json',
      finding: { raw: surface.hub, path: surface.hub },
    })
    return findings
  }
  let hubIsFile = false
  try {
    hubIsFile = statSync(hubPath).isFile()
  } catch {
    hubIsFile = false
  }
  if (!hubIsFile) {
    findings.push({
      doc: 'README.md',
      finding: { raw: surface.hub, path: surface.hub },
    })
  } else {
    findings.push(...inspectHubDocuments(repoRoot, hubPath))
  }
  return findings
}

function inspectHubDocuments(
  repoRoot: string,
  hubPath: string,
): DeclaredHubFinding[] {
  const findings: DeclaredHubFinding[] = []
  const docs = [hubPath]
  for (let index = 0; index < docs.length; index += 1) {
    const currentDoc = docs[index]!
    let body: string
    try {
      body = readFileSync(currentDoc, 'utf8')
    } catch {
      continue
    }
    for (const target of markdownLinkTargets(body)) {
      const parsed = parseHubTarget(currentDoc, target)
      const finding = inspectHubTarget(repoRoot, currentDoc, target, parsed)
      if (finding !== undefined) {
        findings.push(finding)
      }
      if (
        parsed.type === 'internal' &&
        shouldTraverseHubTarget(repoRoot, parsed.targetPath, docs)
      ) {
        docs.push(parsed.targetPath)
      }
    }
  }
  return findings
}

function isExternalHubTarget(target: string): boolean {
  // Keep URL scheme alternatives in alphabetical order after the protocol-relative form.
  return /^(?:\/\/|data:|https?:|javascript:|mailto:)/iu.test(
    normalizePath(target),
  )
}

type ParsedHubTarget =
  | { readonly type: 'external' }
  | { readonly type: 'invalid' }
  | {
      readonly type: 'internal'
      readonly targetPath: string
      readonly fragment: string
    }

function parseHubTarget(currentDoc: string, target: string): ParsedHubTarget {
  if (isExternalHubTarget(target)) {
    return { type: 'external' }
  }
  const indexes = [target.indexOf('#'), target.indexOf('?')].filter(
    index => index !== -1,
  )
  const pathEnd = indexes.reduce(
    (minimum, index) => Math.min(minimum, index),
    target.length,
  )
  const hashIndex = target.indexOf('#')
  const queryIndex = target.indexOf('?')
  try {
    const rawPath = decodeURIComponent(target.slice(0, pathEnd))
    const fragment =
      hashIndex === -1
        ? ''
        : decodeURIComponent(
            target.slice(
              hashIndex + 1,
              queryIndex !== -1 && queryIndex > hashIndex
                ? queryIndex
                : undefined,
            ),
          )
    return {
      type: 'internal',
      targetPath: path.resolve(
        path.dirname(currentDoc),
        rawPath || path.basename(currentDoc),
      ),
      fragment,
    }
  } catch {
    return { type: 'invalid' }
  }
}

function validateHubTargetFragment(
  targetPath: string,
  targetRelative: string,
  fragment: string,
): string | undefined {
  if (!fragment || !targetPath.endsWith('.md')) {
    return undefined
  }
  try {
    const body = readFileSync(targetPath, 'utf8')
    if (
      markdownHeadingIds(body).has(fragment) ||
      markdownExplicitAnchors(body).has(fragment)
    ) {
      return undefined
    }
    return `${targetRelative}#${fragment}`
  } catch {
    return `${targetRelative}#${fragment}`
  }
}

function inspectHubTarget(
  repoRoot: string,
  currentDoc: string,
  target: string,
  parsed: ParsedHubTarget,
): DeclaredHubFinding | undefined {
  if (parsed.type === 'external') {
    return undefined
  }
  const doc = path.relative(repoRoot, currentDoc)
  if (parsed.type === 'invalid') {
    return { doc, finding: { raw: target, path: target } }
  }
  const targetRelative = path.relative(repoRoot, parsed.targetPath)
  let problem = ''
  if (targetRelative.startsWith('..') || path.isAbsolute(targetRelative)) {
    problem = target
  } else if (!existsSync(parsed.targetPath)) {
    problem = targetRelative
  } else {
    problem =
      validateHubTargetFragment(
        parsed.targetPath,
        targetRelative,
        parsed.fragment,
      ) ?? ''
  }
  return problem === ''
    ? undefined
    : { doc, finding: { raw: target, path: problem } }
}

function shouldTraverseHubTarget(
  repoRoot: string,
  targetPath: string,
  docs: readonly string[],
): boolean {
  const relative = normalizePath(path.relative(repoRoot, targetPath))
  if (
    relative.startsWith('../') ||
    path.isAbsolute(relative) ||
    !relative.endsWith('.md') ||
    !existsSync(targetPath)
  ) {
    return false
  }
  // Keep excluded directory alternatives in alphabetical order.
  const excludedDirectory = /^(?:__fixtures__|fixtures?|keel|repo|upstream)$/iu
  return (
    !relative.split('/').some(part => excludedDirectory.test(part)) &&
    !docs.includes(targetPath)
  )
}

export function runDocsReferenceAudit(): DocsReferenceResult {
  const existsFn = (rel: string): boolean =>
    existsSync(path.join(REPO_ROOT, rel))
  const docs = collectDocPaths(REPO_ROOT)
  const all: Array<{ doc: string; finding: DocRefFinding }> = []
  const declaredFindings = declaredHubFindings(REPO_ROOT)
  all.push(...declaredFindings)
  if (declaredFindings.length > 0) {
    process.exitCode = 1
  }
  for (let i = 0, { length } = docs; i < length; i += 1) {
    const abs = docs[i]!
    let text: string
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const findings = classifyCandidates(extractCandidates(text), existsFn)
    const relDoc = path.relative(REPO_ROOT, abs)
    for (let j = 0, { length: jLen } = findings; j < jLen; j += 1) {
      all.push({ doc: relDoc, finding: findings[j]! })
    }
  }
  if (all.length === 0) {
    return { data: { findings: all } }
  }
  if (MODE === 'strict') {
    process.exitCode = 1
  }
  return { data: { findings: all } }
}

export function main(): void {
  const result = runDocsReferenceAudit()
  if (isJsonRequested(process.argv)) {
    process.stdout.write(`${JSON.stringify(result.data, null, 2)}\n`)
    return
  }
  if (result.data.findings.length > 0) {
    logger.warn(
      `docs-file-references-resolve: ${result.data.findings.length} unresolved reference(s). Details are available with --json.`,
    )
    if (MODE === 'strict') {
      process.exitCode = 1
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every repo-relative file path cited in markdown docs exists',
  help: 'Usage: node scripts/vowen/check/docs-file-references-resolve.mts',
  json: 'native',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => {
    main()
  }, SCRIPT_META)
}
/* c8 ignore stop */
