/**
 * @file Zero-dependency parser for `.github/workflows/actions.lock` (`gh
 *   actions-lock` v0.0.2 / v0.0.3). Resolves which symbolic workflow `uses:`
 *   references are covered by a valid cryptographic commit pin (`sha1-<40-hex>`
 *   or `sha256-<64-hex>`) in `dependencies`.
 */

import { toPosix } from './shared.mts'
import {
  isSequenceItem,
  parseFlowSequence,
  parseMappingLine,
  parseYamlScalar,
  stripRestComment,
} from './workflows-actions-lock-yaml.mts'

const SUPPORTED_VERSIONS = new Set(['v0.0.2', 'v0.0.3'])
const ALLOWED_ROOT_KEYS = new Set(['version', 'workflows', 'dependencies'])
const VALID_REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/u
const INVALID_REF_CHAR_RE = /[\\\s\u0000-\u001f?#]/u
const COMMIT_DIGEST_RE = /^(?:sha1-[a-f0-9]{40}|sha256-[a-f0-9]{64})$/iu
const INVALID_DEP_SENTINEL = '\0invalid'

export interface CanonicalActionRef {
  key: string
  owner: string
  repository: string
  ref: string
  hasSubpath: boolean
}

interface ParsedDependency {
  commit?: string
  hostname?: string
  hasHostname: boolean
  seenFields: Set<string>
  uses: string[]
}

interface LockParseState {
  version: string | undefined
  section: 'none' | 'workflows' | 'dependencies'
  seenRootKeys: Set<string>
  sawDocumentStart: boolean
  workflowIndent: number
  currentWorkflow: string | undefined
  depIndent: number
  currentDepKey: string | undefined
  inDepUses: boolean
  depUsesIndent: number
  workflowRefs: Map<string, string[]>
  dependencies: Map<string, ParsedDependency>
}

export function isValidActionsCommitDigest(value: string): boolean {
  return COMMIT_DIGEST_RE.test(value)
}

function isValidRepoSegment(seg: string): boolean {
  return (
    seg.length > 0 &&
    seg !== '.' &&
    seg !== '..' &&
    VALID_REPO_SEGMENT_RE.test(seg)
  )
}

function hasValidSubpathSegments(parts: readonly string[]): boolean {
  for (let i = 2, { length } = parts; i < length; i += 1) {
    const seg = parts[i]!
    if (!seg || seg === '.' || seg === '..') {
      return false
    }
  }
  return true
}

export function canonicalizeActionRef(
  raw: string,
): CanonicalActionRef | undefined {
  if (!raw || raw.trim() !== raw) {
    return undefined
  }
  const atIndex = raw.lastIndexOf('@')
  if (atIndex <= 0 || atIndex === raw.length - 1) {
    return undefined
  }
  const specifier = raw.slice(0, atIndex)
  const ref = raw.slice(atIndex + 1)
  if (
    specifier.includes('@') ||
    INVALID_REF_CHAR_RE.test(specifier) ||
    INVALID_REF_CHAR_RE.test(ref)
  ) {
    return undefined
  }
  const parts = specifier.split('/')
  if (
    parts.length < 2 ||
    !isValidRepoSegment(parts[0]!) ||
    !isValidRepoSegment(parts[1]!) ||
    !hasValidSubpathSegments(parts)
  ) {
    return undefined
  }
  return {
    key: `${parts[0]!.toLowerCase()}/${parts[1]!.toLowerCase()}@${ref}`,
    owner: parts[0]!,
    repository: parts[1]!,
    ref,
    hasSubpath: parts.length > 2,
  }
}

function parseLockDependencyKey(raw: string): string | undefined {
  const parsed = canonicalizeActionRef(raw)
  return parsed && !parsed.hasSubpath ? parsed.key : undefined
}

function handleRootLine(state: LockParseState, trimmed: string): boolean {
  state.currentWorkflow = undefined
  state.currentDepKey = undefined
  state.inDepUses = false
  if (trimmed === '---') {
    if (state.sawDocumentStart || state.seenRootKeys.size > 0) {
      return false
    }
    state.sawDocumentStart = true
    return true
  }
  const entry = parseMappingLine(trimmed)
  if (
    !entry ||
    !ALLOWED_ROOT_KEYS.has(entry.key) ||
    state.seenRootKeys.has(entry.key)
  ) {
    return false
  }
  state.seenRootKeys.add(entry.key)
  if (entry.key === 'version') {
    state.version = parseYamlScalar(entry.rest)
    state.section = 'none'
    return true
  }
  const rest = stripRestComment(entry.rest)
  if (rest !== '' && rest !== '{}') {
    return false
  }
  state.section =
    rest === '{}' ? 'none' : (entry.key as 'workflows' | 'dependencies')
  return true
}

function appendWorkflowFlowRefs(refs: string[], rawRest: string): boolean {
  const flowItems = parseFlowSequence(rawRest)
  if (!flowItems) {
    return false
  }
  for (const item of flowItems) {
    const depKey = parseLockDependencyKey(item)
    if (depKey) {
      refs.push(depKey)
    }
  }
  return true
}

function handleWorkflowsLine(
  state: LockParseState,
  indent: number,
  trimmed: string,
): boolean {
  if (
    state.currentWorkflow !== undefined &&
    indent >= state.workflowIndent &&
    isSequenceItem(trimmed)
  ) {
    const refVal = parseYamlScalar(trimmed.slice(1))
    const depKey = refVal ? parseLockDependencyKey(refVal) : undefined
    if (depKey) {
      state.workflowRefs.get(state.currentWorkflow)!.push(depKey)
    }
    return true
  }
  if (state.workflowIndent !== -1 && indent !== state.workflowIndent) {
    return false
  }
  const entry = parseMappingLine(trimmed)
  const normalizedPath = entry
    ? toPosix(entry.key).replace(/^(?:\.\/)+/u, '')
    : ''
  if (!entry || state.workflowRefs.has(normalizedPath)) {
    return false
  }
  state.workflowIndent = indent
  const refs: string[] = []
  state.workflowRefs.set(normalizedPath, refs)
  if (stripRestComment(entry.rest) === '') {
    state.currentWorkflow = normalizedPath
    return true
  }
  state.currentWorkflow = undefined
  return appendWorkflowFlowRefs(refs, entry.rest)
}

function applyDependencyField(
  state: LockParseState,
  dep: ParsedDependency,
  indent: number,
  entry: { key: string; rest: string },
): boolean {
  if (dep.seenFields.has(entry.key)) {
    return false
  }
  dep.seenFields.add(entry.key)
  if (entry.key === 'commit') {
    dep.commit = parseYamlScalar(entry.rest) ?? ''
  } else if (entry.key === 'hostname') {
    dep.hasHostname = true
    dep.hostname = parseYamlScalar(entry.rest) ?? ''
  } else if (entry.key === 'uses') {
    if (stripRestComment(entry.rest) === '') {
      state.inDepUses = true
      state.depUsesIndent = indent
    } else {
      const flowItems = parseFlowSequence(entry.rest)
      if (!flowItems) {
        dep.uses.push(INVALID_DEP_SENTINEL)
      } else {
        for (const item of flowItems) {
          dep.uses.push(parseLockDependencyKey(item) ?? INVALID_DEP_SENTINEL)
        }
      }
    }
  }
  return true
}

function startDependencyEntry(
  state: LockParseState,
  indent: number,
  trimmed: string,
): boolean {
  state.inDepUses = false
  const entry = parseMappingLine(trimmed)
  if (!entry) {
    return false
  }
  state.depIndent = indent
  const depKey = parseLockDependencyKey(entry.key)
  if (!depKey) {
    state.currentDepKey = undefined
    return true
  }
  if (state.dependencies.has(depKey)) {
    return false
  }
  state.currentDepKey = depKey
  state.dependencies.set(depKey, {
    hasHostname: false,
    seenFields: new Set(),
    uses: [],
  })
  return true
}

function handleDependenciesLine(
  state: LockParseState,
  indent: number,
  trimmed: string,
): boolean {
  if (
    state.inDepUses &&
    state.currentDepKey !== undefined &&
    indent >= state.depUsesIndent &&
    isSequenceItem(trimmed)
  ) {
    const childVal = parseYamlScalar(trimmed.slice(1))
    const childKey = childVal ? parseLockDependencyKey(childVal) : undefined
    state.dependencies
      .get(state.currentDepKey)
      ?.uses.push(childKey ?? INVALID_DEP_SENTINEL)
    return true
  }
  if (state.depIndent !== -1 && indent < state.depIndent) {
    return false
  }
  if (state.depIndent === -1 || indent === state.depIndent) {
    return startDependencyEntry(state, indent, trimmed)
  }
  if (state.currentDepKey === undefined) {
    return true
  }
  state.inDepUses = false
  const entry = parseMappingLine(trimmed)
  return entry
    ? applyDependencyField(
        state,
        state.dependencies.get(state.currentDepKey)!,
        indent,
        entry,
      )
    : true
}

function isTransitivelyPinned(
  key: string,
  version: string,
  dependencies: ReadonlyMap<string, ParsedDependency>,
  visiting: Set<string>,
  validCache: Map<string, boolean>,
): boolean {
  const cached = validCache.get(key)
  if (cached !== undefined) {
    return cached
  }
  if (visiting.has(key)) {
    return false
  }
  const dep = dependencies.get(key)
  const hostOk =
    !dep?.hasHostname || (version !== 'v0.0.2' && dep.hostname === 'github.com')
  if (!dep?.commit || !isValidActionsCommitDigest(dep.commit) || !hostOk) {
    validCache.set(key, false)
    return false
  }
  visiting.add(key)
  let ok = true
  for (const child of dep.uses) {
    if (
      !isTransitivelyPinned(child, version, dependencies, visiting, validCache)
    ) {
      ok = false
      break
    }
  }
  visiting.delete(key)
  validCache.set(key, ok)
  return ok
}

function parseLockLines(yamlText: string): LockParseState | undefined {
  const state: LockParseState = {
    version: undefined,
    section: 'none',
    seenRootKeys: new Set(),
    sawDocumentStart: false,
    workflowIndent: -1,
    currentWorkflow: undefined,
    depIndent: -1,
    currentDepKey: undefined,
    inDepUses: false,
    depUsesIndent: -1,
    workflowRefs: new Map(),
    dependencies: new Map(),
  }
  const lines = yamlText.split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const indent = line.length - line.trimStart().length
    if (indent === 0) {
      if (trimmed === '...') {
        break
      }
      if (!handleRootLine(state, trimmed)) {
        return undefined
      }
    } else if (state.section === 'workflows') {
      if (!handleWorkflowsLine(state, indent, trimmed)) {
        return undefined
      }
    } else if (
      state.section === 'dependencies' &&
      !handleDependenciesLine(state, indent, trimmed)
    ) {
      return undefined
    }
  }
  return state
}

export function parseActionsLockPinnedRefs(
  yamlText: string,
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  const state = parseLockLines(yamlText)
  if (!state?.version || !SUPPORTED_VERSIONS.has(state.version)) {
    return result
  }
  const validCache = new Map<string, boolean>()
  const visiting = new Set<string>()
  for (const [workflowPath, refs] of state.workflowRefs) {
    const pinned = new Set<string>()
    for (const key of refs) {
      if (
        isTransitivelyPinned(
          key,
          state.version,
          state.dependencies,
          visiting,
          validCache,
        )
      ) {
        pinned.add(key)
      }
    }
    result.set(workflowPath, pinned)
  }
  return result
}
