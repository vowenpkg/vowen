/*
 * @file Code-as-law for pnpm compatibility and security patches (see
 *   docs/vowen/agents.md/pnpm-patching.md). Every `patchedDependencies` entry
 *   must be JUSTIFIED on its own terms:
 *     1. a rationale comment naming the API contract or GHSA it addresses,
 *     2. the referenced .patch file exists and has a canonical owner,
 *     3. the patched `<pkg>@<ver>` is actually RESOLVED in pnpm-lock.yaml
 *        (unless pnpm v12.30+ `unused: ignore` is declared; `warn` warns),
 *     4. any pnpm v12.30+ `unused` mode is `error | warn | ignore`, any `fixes`
 *        entries are valid `GHSA-xxxx-xxxx-xxxx` IDs, and any `configDependencies`
 *        static `include: [patchedDependencies]` entry carries an integrity pin.
 *   Self-contained (reads pnpm-workspace.yaml + pnpm-lock.yaml).
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'
import path from 'node:path'

import { patchReferenceHasOwner } from '../patches/ownership.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const WORKSPACE = 'pnpm-workspace.yaml'
const LOCKFILE = 'pnpm-lock.yaml'
const VALID_UNUSED = new Set(['error', 'warn', 'ignore'])
const GHSA_ID_RE = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/
const INTEGRITY_RE = /(?:^|\+)sha(?:256|384|512)-[A-Za-z0-9+/=]+/

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface DedupPatchesOptions {
  cwd?: string | undefined
}

export interface JustifiedPatchEntry {
  spec: string
  inRules: boolean
  patchPath?: string | undefined
  hasComment: boolean
  unused?: string | undefined
  fixesSpecified: boolean
  fixes: string[]
}

export interface ConfigPatchSource {
  name: string
  hasIntegrity: boolean
  includesPatches: boolean
}

function countIndent(line: string): number {
  let i = 0
  while (i < line.length && line.charCodeAt(i) === 32) {
    i += 1
  }
  return i
}

function scanQuotedEnd(text: string, start: number, quote: "'" | '"'): number {
  for (let i = start + 1, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (quote === "'" && ch === "'") {
      if (text[i + 1] === "'") {
        i += 1
      } else {
        return i
      }
    } else if (quote === '"') {
      if (ch === '\\') {
        i += 1
      } else if (ch === '"') {
        return i
      }
    }
  }
  return -1
}

function stripYamlComment(raw: string): string {
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const ch = raw[i]!
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(raw, i, ch)
      if (end === -1) {
        return raw.trim()
      }
      i = end
    } else if (
      ch === '#' &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim()
    }
  }
  return raw.trim()
}

function unquoteScalar(raw: string): string {
  const cleaned = stripYamlComment(raw)
  if (!cleaned) {
    return ''
  }
  if (cleaned[0] === "'" && cleaned.length >= 2 && cleaned.endsWith("'")) {
    return cleaned.slice(1, -1).replaceAll("''", "'").trim()
  }
  if (cleaned[0] === '"' && cleaned.length >= 2 && cleaned.endsWith('"')) {
    return cleaned
      .slice(1, -1)
      .replace(/\\(["\\])/g, '$1')
      .trim()
  }
  return cleaned
}

function parseFlowListChunk(raw: string): { items: string[]; closed: boolean } {
  const cleaned = stripYamlComment(raw)
  const items: string[] = []
  let start = 0
  let closed = false
  for (let i = 0, { length } = cleaned; i <= length; i += 1) {
    const ch = cleaned[i]
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(cleaned, i, ch)
      if (end === -1) {
        break
      }
      i = end
    } else if (i === length || ch === ',' || ch === ']') {
      const val = unquoteScalar(cleaned.slice(start, i))
      if (val) {
        items.push(val)
      }
      start = i + 1
      if (ch === ']') {
        closed = true
        break
      }
    }
  }
  return { items, closed }
}

function splitYamlEntry(
  trimmed: string,
): { key: string; rawValue: string } | undefined {
  const cleaned = stripYamlComment(trimmed)
  if (!cleaned || cleaned === '-' || cleaned.startsWith('- ')) {
    return undefined
  }
  const quote = cleaned[0]
  if (quote === "'" || quote === '"') {
    const close = scanQuotedEnd(cleaned, 0, quote)
    if (close === -1 || cleaned.slice(close + 1).search(/^\s*:/) === -1) {
      return undefined
    }
    const colon = cleaned.indexOf(':', close + 1)
    const key = unquoteScalar(cleaned.slice(0, close + 1))
    return key ? { key, rawValue: cleaned.slice(colon + 1) } : undefined
  }
  const match = /:(?:\s|$)/.exec(cleaned)
  const colon = match ? match.index : cleaned.indexOf(':')
  if (colon === -1) {
    return undefined
  }
  const key = cleaned.slice(0, colon).trim()
  return key ? { key, rawValue: cleaned.slice(colon + 1) } : undefined
}

function parseFlowMapEntries(
  raw: string,
): Array<{ key: string; rawValue: string }> | undefined {
  const cleaned = stripYamlComment(raw)
  if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) {
    return undefined
  }
  const inner = cleaned.slice(1, -1)
  const entries: Array<{ key: string; rawValue: string }> = []
  let start = 0
  let braceDepth = 0
  let bracketDepth = 0
  for (let i = 0, { length } = inner; i <= length; i += 1) {
    const ch = inner[i]
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(inner, i, ch)
      if (end === -1) {
        break
      }
      i = end
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth -= 1
    } else if (ch === '[') {
      bracketDepth += 1
    } else if (ch === ']') {
      bracketDepth -= 1
    } else if (
      (i === length || ch === ',') &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      const chunk = inner.slice(start, i).trim()
      if (chunk) {
        const kv = splitYamlEntry(chunk)
        if (kv) {
          entries.push(kv)
        }
      }
      start = i + 1
    }
  }
  return entries
}

function isLocalIncludePath(name: string): boolean {
  return (
    name.startsWith('./') || name.startsWith('../') || name.startsWith('/')
  )
}

function matchSectionHeader(
  line: string,
  name: string,
): { rawValue: string } | undefined {
  if (countIndent(line) !== 0) {
    return undefined
  }
  const kv = splitYamlEntry(line.trim())
  if (!kv || kv.key !== name) {
    return undefined
  }
  return { rawValue: kv.rawValue }
}

function isTopLevelBoundary(line: string, trimmed: string): boolean {
  return countIndent(line) === 0 && trimmed !== '' && !trimmed.startsWith('#')
}

function isBulletLine(trimmed: string): boolean {
  return trimmed === '-' || trimmed.startsWith('- ')
}

interface ConfigParseState {
  entryIndent: number
  current?: ConfigPatchSource | undefined
  inList: boolean
  inFlow: boolean
  listIndent: number
  sources: ConfigPatchSource[]
}

function registerConfigSourceEntry(
  state: ConfigParseState,
  kv: { key: string; rawValue: string },
  indent: number,
): void {
  state.entryIndent = indent
  state.inList = false
  state.inFlow = false
  const flowFields = parseFlowMapEntries(kv.rawValue)
  const scalar = unquoteScalar(kv.rawValue)
  const src: ConfigPatchSource = {
    name: kv.key,
    hasIntegrity: Boolean(!flowFields && scalar && INTEGRITY_RE.test(scalar)),
    includesPatches: false,
  }
  state.sources.push(src)
  if (flowFields) {
    for (let i = 0, { length } = flowFields; i < length; i += 1) {
      applyConfigSourceField(state, src, flowFields[i]!, indent + 2)
    }
    state.inList = false
    state.inFlow = false
    state.current = undefined
  } else {
    state.current = scalar ? undefined : src
  }
}

function stepConfigLine(state: ConfigParseState, line: string): void {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return
  }
  if (state.inFlow) {
    const chunk = parseFlowListChunk(trimmed)
    if (state.current && chunk.items.includes('patchedDependencies')) {
      state.current.includesPatches = true
    }
    if (chunk.closed) {
      state.inFlow = false
    }
    return
  }
  const indent = countIndent(line)
  if (state.inList && indent >= state.listIndent && isBulletLine(trimmed)) {
    if (
      state.current &&
      unquoteScalar(trimmed.slice(1)) === 'patchedDependencies'
    ) {
      state.current.includesPatches = true
    }
    return
  }
  if (indent <= state.listIndent) {
    state.inList = false
  }
  const kv = splitYamlEntry(trimmed)
  if (!kv) {
    return
  }
  if (state.entryIndent === -1 || indent <= state.entryIndent) {
    registerConfigSourceEntry(state, kv, indent)
  } else if (state.current) {
    applyConfigSourceField(state, state.current, kv, indent)
  }
}

function applyConfigSourceField(
  state: ConfigParseState,
  current: ConfigPatchSource,
  kv: { key: string; rawValue: string },
  indent: number,
): void {
  const scalar = unquoteScalar(kv.rawValue)
  if (
    (kv.key === 'version' ||
      kv.key === 'specifier' ||
      kv.key === 'integrity') &&
    INTEGRITY_RE.test(scalar)
  ) {
    current.hasIntegrity = true
    return
  }
  if (kv.key !== 'include') {
    return
  }
  const cleaned = stripYamlComment(kv.rawValue)
  if (cleaned.startsWith('[')) {
    const chunk = parseFlowListChunk(cleaned.slice(1))
    if (chunk.items.includes('patchedDependencies')) {
      current.includesPatches = true
    }
    state.inList = false
    state.inFlow = !chunk.closed
  } else {
    state.inFlow = false
    state.inList = cleaned === ''
    state.listIndent = indent
  }
}

function parseTopLevelPatchIncludes(lines: readonly string[]): Set<string> {
  const included = new Set<string>()
  const start = lines.findIndex(line => matchSectionHeader(line, 'include'))
  if (start === -1) {
    return included
  }
  const header = matchSectionHeader(lines[start]!, 'include')!
  const inlineEntries = parseFlowMapEntries(header.rawValue)
  if (inlineEntries) {
    for (let i = 0, { length } = inlineEntries; i < length; i += 1) {
      const entry = inlineEntries[i]!
      if (isLocalIncludePath(entry.key)) {
        continue
      }
      const cleaned = stripYamlComment(entry.rawValue)
      if (
        cleaned.startsWith('[') &&
        parseFlowListChunk(cleaned.slice(1)).items.includes(
          'patchedDependencies',
        )
      ) {
        included.add(entry.key)
      }
    }
    return included
  }
  if (stripYamlComment(header.rawValue) !== '') {
    return included
  }
  let entryIndent = -1
  let currentPkg: string | undefined
  let inList = false
  let inFlow = false
  let listIndent = -1
  for (let i = start + 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (isTopLevelBoundary(line, trimmed)) {
      break
    }
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (inFlow) {
      const chunk = parseFlowListChunk(trimmed)
      if (
        currentPkg &&
        !isLocalIncludePath(currentPkg) &&
        chunk.items.includes('patchedDependencies')
      ) {
        included.add(currentPkg)
      }
      if (chunk.closed) {
        inFlow = false
      }
      continue
    }
    const indent = countIndent(line)
    if (inList && indent >= listIndent && isBulletLine(trimmed)) {
      if (
        currentPkg &&
        !isLocalIncludePath(currentPkg) &&
        unquoteScalar(trimmed.slice(1)) === 'patchedDependencies'
      ) {
        included.add(currentPkg)
      }
      continue
    }
    if (indent <= listIndent) {
      inList = false
    }
    const kv = splitYamlEntry(trimmed)
    if (!kv || (entryIndent !== -1 && indent > entryIndent)) {
      continue
    }
    entryIndent = indent
    currentPkg = kv.key
    const cleaned = stripYamlComment(kv.rawValue)
    if (cleaned.startsWith('[')) {
      const chunk = parseFlowListChunk(cleaned.slice(1))
      if (
        !isLocalIncludePath(kv.key) &&
        chunk.items.includes('patchedDependencies')
      ) {
        included.add(kv.key)
      }
      inList = false
      inFlow = !chunk.closed
    } else {
      inFlow = false
      inList = cleaned === ''
      listIndent = indent
    }
  }
  return included
}

export function parseConfigPatchSources(
  lines: readonly string[],
): ConfigPatchSource[] {
  const topIncluded = parseTopLevelPatchIncludes(lines)
  const start = lines.findIndex(line =>
    matchSectionHeader(line, 'configDependencies'),
  )
  const state: ConfigParseState = {
    entryIndent: -1,
    inList: false,
    inFlow: false,
    listIndent: -1,
    sources: [],
  }
  if (start !== -1) {
    const header = matchSectionHeader(lines[start]!, 'configDependencies')!
    const inlineEntries = parseFlowMapEntries(header.rawValue)
    if (inlineEntries) {
      for (let i = 0, { length } = inlineEntries; i < length; i += 1) {
        registerConfigSourceEntry(state, inlineEntries[i]!, 2)
      }
    } else if (stripYamlComment(header.rawValue) === '') {
      for (let i = start + 1, { length } = lines; i < length; i += 1) {
        const line = lines[i]!
        if (isTopLevelBoundary(line, line.trim())) {
          break
        }
        stepConfigLine(state, line)
      }
    }
  }
  const byName = new Map(state.sources.map(src => [src.name, src]))
  for (const name of topIncluded) {
    const existing = byName.get(name)
    if (existing) {
      existing.includesPatches = true
    } else {
      const added: ConfigPatchSource = {
        name,
        hasIntegrity: false,
        includesPatches: true,
      }
      state.sources.push(added)
      byName.set(name, added)
    }
  }
  return state.sources.filter(src => src.includesPatches)
}

interface PatchedParseState {
  entryIndent: number
  inRules: boolean
  ruleEntryIndent: number
  hasRules: boolean
  invalidRules: boolean
  pendingComment: boolean
  current?: JustifiedPatchEntry | undefined
  inFixesList: boolean
  inFixesFlow: boolean
  fixesIndent: number
  defaultUnused?: string | undefined
  entries: JustifiedPatchEntry[]
}

function applyPatchNestedField(
  state: PatchedParseState,
  entry: JustifiedPatchEntry,
  kv: { key: string; rawValue: string },
  indent: number,
): void {
  const scalar = unquoteScalar(kv.rawValue)
  if (kv.key === 'path' && scalar) {
    entry.patchPath = scalar
  } else if (kv.key === 'unused') {
    entry.unused = scalar
  } else if (kv.key === 'fixes') {
    entry.fixesSpecified = true
    const cleaned = stripYamlComment(kv.rawValue)
    if (cleaned.startsWith('[')) {
      const chunk = parseFlowListChunk(cleaned.slice(1))
      entry.fixes.push(...chunk.items)
      state.inFixesList = false
      state.inFixesFlow = !chunk.closed
    } else {
      state.inFixesFlow = false
      state.inFixesList = cleaned === ''
      state.fixesIndent = indent
    }
  }
}

function consumePatchListLine(
  state: PatchedParseState,
  trimmed: string,
  indent: number,
): boolean {
  if (state.inFixesFlow) {
    const chunk = parseFlowListChunk(trimmed)
    if (state.current) {
      state.current.fixes.push(...chunk.items)
    }
    if (chunk.closed) {
      state.inFixesFlow = false
    }
    return true
  }
  if (
    state.inFixesList &&
    indent >= state.fixesIndent &&
    isBulletLine(trimmed)
  ) {
    const advisory = unquoteScalar(trimmed.slice(1))
    if (advisory && state.current) {
      state.current.fixes.push(advisory)
    }
    return true
  }
  if (indent <= state.fixesIndent) {
    state.inFixesList = false
  }
  return false
}

function startJustifiedPatchEntry(
  state: PatchedParseState,
  kv: { key: string; rawValue: string },
  inRules: boolean,
): void {
  const flowFields = parseFlowMapEntries(kv.rawValue)
  if (flowFields) {
    const entry: JustifiedPatchEntry = {
      spec: kv.key,
      inRules,
      hasComment: state.pendingComment,
      fixesSpecified: false,
      fixes: [],
    }
    state.entries.push(entry)
    state.current = entry
    for (let i = 0, { length } = flowFields; i < length; i += 1) {
      applyPatchNestedField(state, entry, flowFields[i]!, 0)
    }
    state.current = undefined
    state.inFixesList = false
    state.inFixesFlow = false
    state.pendingComment = false
    return
  }
  const scalar = unquoteScalar(kv.rawValue)
  const entry: JustifiedPatchEntry = {
    spec: kv.key,
    inRules,
    ...(scalar ? { patchPath: scalar } : {}),
    hasComment: state.pendingComment,
    fixesSpecified: false,
    fixes: [],
  }
  state.entries.push(entry)
  state.current = scalar ? undefined : entry
  state.pendingComment = false
}

function applyPatchedTopEntry(
  state: PatchedParseState,
  kv: { key: string; rawValue: string },
  indent: number,
): void {
  state.entryIndent = indent
  state.inRules = false
  state.ruleEntryIndent = -1
  state.inFixesList = false
  state.inFixesFlow = false
  state.current = undefined
  const scalar = unquoteScalar(kv.rawValue)
  if (kv.key === 'unused') {
    state.defaultUnused = scalar
    state.pendingComment = false
    return
  }
  if (kv.key === 'rules') {
    state.hasRules = true
    const cleaned = stripYamlComment(kv.rawValue)
    if (cleaned === '') {
      state.inRules = true
      state.pendingComment = false
      return
    }
    const flowRules = parseFlowMapEntries(kv.rawValue)
    if (flowRules) {
      state.pendingComment = false
      for (let i = 0, { length } = flowRules; i < length; i += 1) {
        startJustifiedPatchEntry(state, flowRules[i]!, true)
      }
      return
    }
    state.invalidRules = true
    state.pendingComment = false
    return
  }
  startJustifiedPatchEntry(state, kv, false)
}

function stepPatchedLine(state: PatchedParseState, line: string): void {
  const trimmed = line.trim()
  if (trimmed === '') {
    return
  }
  const indent = countIndent(line)
  if (trimmed.startsWith('#')) {
    if (state.inRules && indent > state.entryIndent) {
      if (state.ruleEntryIndent === -1 || indent <= state.ruleEntryIndent) {
        state.pendingComment = true
      }
    } else if (state.entryIndent === -1 || indent <= state.entryIndent) {
      state.pendingComment = true
    }
    return
  }
  if (consumePatchListLine(state, trimmed, indent)) {
    return
  }
  const kv = splitYamlEntry(trimmed)
  if (!kv) {
    state.pendingComment = false
    return
  }
  if (state.entryIndent === -1 || indent <= state.entryIndent) {
    applyPatchedTopEntry(state, kv, indent)
    return
  }
  if (state.inRules) {
    if (state.ruleEntryIndent === -1 || indent <= state.ruleEntryIndent) {
      state.ruleEntryIndent = indent
      state.inFixesList = false
      state.inFixesFlow = false
      startJustifiedPatchEntry(state, kv, true)
      return
    }
    state.pendingComment = false
    if (state.current) {
      applyPatchNestedField(state, state.current, kv, indent)
    }
    return
  }
  state.pendingComment = false
  if (state.current) {
    applyPatchNestedField(state, state.current, kv, indent)
  }
}

export function parsePatchedDependencies(lines: readonly string[]): {
  present: boolean
  defaultUnused?: string | undefined
  hasRules: boolean
  invalidRules: boolean
  entries: JustifiedPatchEntry[]
} {
  const start = lines.findIndex(line =>
    matchSectionHeader(line, 'patchedDependencies'),
  )
  if (start === -1) {
    return {
      present: false,
      hasRules: false,
      invalidRules: false,
      entries: [],
    }
  }
  const state: PatchedParseState = {
    entryIndent: -1,
    inRules: false,
    ruleEntryIndent: -1,
    hasRules: false,
    invalidRules: false,
    pendingComment: false,
    inFixesList: false,
    inFixesFlow: false,
    fixesIndent: -1,
    entries: [],
  }
  const header = matchSectionHeader(lines[start]!, 'patchedDependencies')!
  const inlineEntries = parseFlowMapEntries(header.rawValue)
  if (inlineEntries) {
    for (let i = 0, { length } = inlineEntries; i < length; i += 1) {
      applyPatchedTopEntry(state, inlineEntries[i]!, 2)
    }
  } else if (stripYamlComment(header.rawValue) === '') {
    for (let i = start + 1, { length } = lines; i < length; i += 1) {
      const line = lines[i]!
      if (isTopLevelBoundary(line, line.trim())) {
        break
      }
      stepPatchedLine(state, line)
    }
  }
  return {
    present: true,
    defaultUnused: state.defaultUnused,
    hasRules: state.hasRules,
    invalidRules: state.invalidRules,
    entries: state.entries,
  }
}

export function resolvedInLockfile(
  spec: string,
  options?: DedupPatchesOptions | undefined,
): boolean {
  const { cwd = '.' } = { __proto__: null, ...options } as DedupPatchesOptions
  const lockfile = path.resolve(cwd, LOCKFILE)
  if (!existsSync(lockfile)) {
    return true
  }
  const lock = readFileSync(lockfile, 'utf8')
  const re = new RegExp(`^ {2}'?${escapeRegExp(spec)}(?:'|@|\\(|:)`, 'm')
  return re.test(lock)
}

function validatePatchMetadata(
  entry: JustifiedPatchEntry,
  findings: string[],
): void {
  if (entry.unused !== undefined && !VALID_UNUSED.has(entry.unused)) {
    findings.push(
      `patchedDependencies['${entry.spec}'].unused '${entry.unused}' is invalid. Expected 'error', 'warn', or 'ignore'.`,
    )
  }
  if (!entry.fixesSpecified) {
    return
  }
  if (entry.fixes.length === 0) {
    findings.push(
      `patchedDependencies['${entry.spec}'].fixes must list at least one GHSA advisory ID.`,
    )
  }
  for (let i = 0, { length } = entry.fixes; i < length; i += 1) {
    const advisory = entry.fixes[i]!
    if (!GHSA_ID_RE.test(advisory)) {
      findings.push(
        `patchedDependencies['${entry.spec}'].fixes entry '${advisory}' is not a valid GHSA advisory ID (expected GHSA-xxxx-xxxx-xxxx).`,
      )
    }
  }
}

function validatePatchEntry(config: {
  cwd: string
  entry: JustifiedPatchEntry
  defaultUnused: string | undefined
  findings: string[]
}): void {
  const { cwd, entry, defaultUnused, findings } = config
  validatePatchMetadata(entry, findings)
  if (!entry.hasComment) {
    findings.push(
      `patchedDependencies['${entry.spec}'] has no rationale comment. Add a ` +
        `comment above it naming the API contract the patch restores and ` +
        `the consumer that needs it (see docs/vowen/agents.md/pnpm-patching.md).`,
    )
  }
  if (!entry.patchPath) {
    findings.push(
      `patchedDependencies['${entry.spec}'] object entry is missing a 'path' field.`,
    )
  } else {
    if (!patchReferenceHasOwner({ patchPath: entry.patchPath, spec: entry.spec })) {
      findings.push(
        `Patch ownership is invalid at ${entry.patchPath}. Expected the declared vowen patch or a repo-owned patch under patches/repo/. Update patchedDependencies to its canonical owner.`,
      )
    }
    if (!existsSync(path.resolve(cwd, entry.patchPath))) {
      findings.push(
        `patchedDependencies['${entry.spec}'] references a missing patch file ` +
          `'${entry.patchPath}'. Restore the file or remove the entry.`,
      )
    }
  }
  const effectiveUnused = entry.unused ?? defaultUnused ?? 'error'
  if (effectiveUnused === 'ignore') {
    return
  }
  if (!resolvedInLockfile(entry.spec, { cwd })) {
    const msg =
      `patchedDependencies['${entry.spec}'] patches a version not resolved in ` +
      `${LOCKFILE} — the patch is inapplicable (dead weight). Drop it, or ` +
      `fix the pkg@version it targets to one that actually resolves.`
    if (effectiveUnused === 'warn') {
      logger.warn(msg)
    } else {
      findings.push(msg)
    }
  }
}

export function main(options?: DedupPatchesOptions | undefined): void {
  const { cwd = '.' } = { __proto__: null, ...options } as DedupPatchesOptions
  const workspace = path.resolve(cwd, WORKSPACE)
  if (!existsSync(workspace)) {
    return
  }
  const lines = readFileSync(workspace, 'utf8').split(/\r?\n/)
  const configSources = parseConfigPatchSources(lines)
  const parsed = parsePatchedDependencies(lines)
  if (!parsed.present && configSources.length === 0) {
    logger.log('No patchedDependencies — nothing to justify.')
    return
  }
  const findings: string[] = []
  for (let i = 0, { length } = configSources; i < length; i += 1) {
    const src = configSources[i]!
    if (!src.hasIntegrity) {
      findings.push(
        `configDependencies['${src.name}'] includes patchedDependencies without a pinned integrity hash (+sha512-... or +sha256-...).`,
      )
    }
  }
  if (parsed.invalidRules) {
    findings.push(
      'patchedDependencies.rules must be a mapping of package specs to patch entries.',
    )
  }
  if (parsed.defaultUnused !== undefined) {
    if (!parsed.hasRules) {
      findings.push(
        'patchedDependencies.unused requires patchedDependencies.rules; move patch entries under patchedDependencies.rules.',
      )
    }
    if (!VALID_UNUSED.has(parsed.defaultUnused)) {
      findings.push(
        `patchedDependencies.unused '${parsed.defaultUnused}' is invalid. Expected 'error', 'warn', or 'ignore'.`,
      )
    }
  }
  for (let i = 0, { length } = parsed.entries; i < length; i += 1) {
    const entry = parsed.entries[i]!
    if (parsed.hasRules && !entry.inRules) {
      findings.push(
        `patchedDependencies['${entry.spec}'] must be nested under patchedDependencies.rules when patchedDependencies.rules is used.`,
      )
    }
    validatePatchEntry({
      cwd,
      entry,
      defaultUnused: parsed.defaultUnused,
      findings,
    })
  }
  if (findings.length > 0) {
    for (let i = 0, { length } = findings; i < length; i += 1) {
      logger.fail(`${findings[i]!}`)
    }
    logger.error('')
    logger.error(
      `${findings.length} unjustified pnpm patch entr${findings.length === 1 ? 'y' : 'ies'}.`,
    )
    process.exitCode = 1
    return
  }
  logger.log('All pnpm patch entries are justified.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every pnpm patch entry is justified and resolves in the lockfile',
  help: 'Usage: node .vowen/scripts/check/dedup-patches-are-justified.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
