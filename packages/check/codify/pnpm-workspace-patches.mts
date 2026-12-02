/**
 * @file Pure parser and constants for pnpm v12.30+ `configDependencies`,
 *   top-level `include`, and `patchedDependencies` (flat or `unused` + `rules`)
 *   sections in `pnpm-workspace.yaml` and config-dependency `config.yaml`.
 */

import {
  countIndent,
  parseFlowListChunk,
  parseFlowMapEntries,
  splitKeyValue,
  stripInlineCommentAndQuotes,
  stripYamlComment,
} from './pnpm-workspace-yaml-scan.mts'

export interface ParsedConfigDep {
  name: string
  line: number
  hasIntegrity: boolean
  includeSpecified: boolean
  includeLine?: number
  includes: string[]
}

export interface ParsedTopLevelInclude {
  name: string
  line: number
  includes: string[]
}

export interface ParsedWorkspacePatch {
  spec: string
  line: number
  inRules: boolean
  patchPath?: string
  unused?: string
  unusedLine?: number
  fixesSpecified: boolean
  fixesLine?: number
  fixes: string[]
}

export interface ParsedWorkspacePatchConfig {
  configDeps: ParsedConfigDep[]
  topLevelIncludes: ParsedTopLevelInclude[]
  defaultUnused?: { value: string; line: number }
  hasRules: boolean
  rulesLine?: number
  invalidRules?: { value: string; line: number }
  patches: ParsedWorkspacePatch[]
}

export const VALID_VIRTUAL_STORE_TYPES: ReadonlySet<string> = new Set([
  'global',
  'project',
])

export const DEPRECATED_CONFIG_DEP_INCLUDES: ReadonlySet<string> = new Set([
  'peerDependencyRules',
  'catalog.unused',
  'overrides.unused',
  'permissions.unused',
])

export const VALID_PATCHED_UNUSED_MODES: ReadonlySet<string> = new Set([
  'error',
  'warn',
  'ignore',
])

export const VALID_CONFIG_DEP_INCLUDES: ReadonlySet<string> = new Set([
  'allowBuilds',
  'allowUnusedPatches',
  'auditConfig',
  'catalog',
  'catalogs',
  'ignoredBuiltDependencies',
  'minimumReleaseAgeExclude',
  'neverBuiltDependencies',
  'onlyBuiltDependencies',
  'overrides',
  'packageExtensions',
  'patchedDependencies',
  'peerDependencyRules',
  'supportedArchitectures',
  'trustPolicyExclude',
])

export const GHSA_ID_RE = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/u

export function isLocalIncludePath(name: string): boolean {
  return (
    name.startsWith('./') || name.startsWith('../') || name.startsWith('/')
  )
}

const CONFLICT_RE = /^(?:<<<<<<< |>>>>>>> )/u
const INTEGRITY_HASH_RE = /(?:^|\+)sha(?:256|384|512)-[A-Za-z0-9+/=]+/u

interface PatchParseState {
  section: 'none' | 'configDependencies' | 'include' | 'patchedDependencies'
  entryIndent: number
  inRules: boolean
  ruleEntryIndent: number
  currentConfigDep?: ParsedConfigDep
  currentInclude?: ParsedTopLevelInclude
  currentPatch?: ParsedWorkspacePatch
  listMode: 'none' | 'include' | 'topInclude' | 'fixes'
  flowListMode: 'none' | 'include' | 'topInclude' | 'fixes'
  listKeyIndent: number
  configDeps: ParsedConfigDep[]
  topLevelIncludes: ParsedTopLevelInclude[]
  defaultUnused?: { value: string; line: number }
  hasRules: boolean
  rulesLine?: number
  invalidRules?: { value: string; line: number }
  patches: ParsedWorkspacePatch[]
}

function clearActiveContext(state: PatchParseState): void {
  state.currentConfigDep = undefined
  state.currentInclude = undefined
  state.currentPatch = undefined
  state.listMode = 'none'
  state.flowListMode = 'none'
  state.entryIndent = -1
  state.inRules = false
  state.ruleEntryIndent = -1
}

function pushToActiveList(
  state: PatchParseState,
  mode: 'include' | 'topInclude' | 'fixes',
  items: readonly string[],
): void {
  if (mode === 'include' && state.currentConfigDep) {
    state.currentConfigDep.includes.push(...items)
  } else if (mode === 'topInclude' && state.currentInclude) {
    state.currentInclude.includes.push(...items)
  } else if (mode === 'fixes' && state.currentPatch) {
    state.currentPatch.fixes.push(...items)
  }
}

function startListField(
  state: PatchParseState,
  mode: 'include' | 'topInclude' | 'fixes',
  rawValue: string,
  indent: number,
): void {
  const cleaned = stripYamlComment(rawValue)
  if (cleaned.startsWith('[')) {
    const chunk = parseFlowListChunk(cleaned.slice(1))
    pushToActiveList(state, mode, chunk.items)
    state.listMode = 'none'
    state.flowListMode = chunk.closed ? 'none' : mode
    return
  }
  state.flowListMode = 'none'
  state.listMode = cleaned ? 'none' : mode
  state.listKeyIndent = indent
}

function handleConfigDepField(
  state: PatchParseState,
  dep: ParsedConfigDep,
  kv: { key: string; rawValue: string },
  lineNum: number,
  indent: number,
): void {
  const scalar = stripInlineCommentAndQuotes(kv.rawValue)
  if (
    (kv.key === 'version' ||
      kv.key === 'specifier' ||
      kv.key === 'integrity') &&
    INTEGRITY_HASH_RE.test(scalar)
  ) {
    dep.hasIntegrity = true
    return
  }
  if (kv.key !== 'include') {
    return
  }
  dep.includeSpecified = true
  dep.includeLine = lineNum
  startListField(state, 'include', kv.rawValue, indent)
}

function handlePatchField(
  state: PatchParseState,
  patch: ParsedWorkspacePatch,
  kv: { key: string; rawValue: string },
  lineNum: number,
  indent: number,
): void {
  const scalar = stripInlineCommentAndQuotes(kv.rawValue)
  if (kv.key === 'path' && scalar) {
    patch.patchPath = scalar
  } else if (kv.key === 'unused') {
    patch.unused = scalar
    patch.unusedLine = lineNum
  } else if (kv.key === 'fixes') {
    patch.fixesSpecified = true
    patch.fixesLine = lineNum
    startListField(state, 'fixes', kv.rawValue, indent)
  }
}

function startPatchEntry(
  state: PatchParseState,
  kv: { key: string; rawValue: string },
  lineNum: number,
  inRules: boolean,
): void {
  const flowFields = parseFlowMapEntries(kv.rawValue)
  if (flowFields) {
    const patch: ParsedWorkspacePatch = {
      spec: kv.key,
      line: lineNum,
      inRules,
      fixesSpecified: false,
      fixes: [],
    }
    state.patches.push(patch)
    state.currentPatch = patch
    for (const field of flowFields) {
      handlePatchField(state, patch, field, lineNum, 0)
    }
    state.currentPatch = undefined
    state.listMode = 'none'
    state.flowListMode = 'none'
    return
  }
  const scalar = stripInlineCommentAndQuotes(kv.rawValue)
  const patch: ParsedWorkspacePatch = {
    spec: kv.key,
    line: lineNum,
    inRules,
    ...(scalar ? { patchPath: scalar } : {}),
    fixesSpecified: false,
    fixes: [],
  }
  state.patches.push(patch)
  state.currentPatch = scalar ? undefined : patch
}

function handleEntryHeader(
  state: PatchParseState,
  kv: { key: string; rawValue: string },
  lineNum: number,
  indent: number,
): void {
  state.entryIndent = indent
  state.inRules = false
  state.ruleEntryIndent = -1
  state.listMode = 'none'
  state.flowListMode = 'none'
  state.currentConfigDep = undefined
  state.currentInclude = undefined
  state.currentPatch = undefined
  const scalar = stripInlineCommentAndQuotes(kv.rawValue)
  if (state.section === 'configDependencies') {
    const flowFields = parseFlowMapEntries(kv.rawValue)
    const dep: ParsedConfigDep = {
      name: kv.key,
      line: lineNum,
      hasIntegrity: Boolean(
        !flowFields && scalar && INTEGRITY_HASH_RE.test(scalar),
      ),
      includeSpecified: false,
      includes: [],
    }
    state.configDeps.push(dep)
    if (flowFields) {
      state.currentConfigDep = dep
      for (const field of flowFields) {
        handleConfigDepField(state, dep, field, lineNum, indent + 2)
      }
      state.currentConfigDep = undefined
      state.listMode = 'none'
      state.flowListMode = 'none'
    } else {
      state.currentConfigDep = scalar ? undefined : dep
    }
    return
  }
  if (state.section === 'include') {
    const inc: ParsedTopLevelInclude = {
      name: kv.key,
      line: lineNum,
      includes: [],
    }
    state.topLevelIncludes.push(inc)
    state.currentInclude = inc
    startListField(state, 'topInclude', kv.rawValue, indent)
    return
  }
  if (kv.key === 'unused') {
    state.defaultUnused = { value: scalar, line: lineNum }
    return
  }
  if (kv.key === 'rules') {
    state.hasRules = true
    state.rulesLine = lineNum
    const cleaned = stripYamlComment(kv.rawValue)
    if (cleaned === '') {
      state.inRules = true
      return
    }
    const flowRules = parseFlowMapEntries(kv.rawValue)
    if (flowRules) {
      for (const ruleKv of flowRules) {
        startPatchEntry(state, ruleKv, lineNum, true)
      }
      state.currentPatch = undefined
      state.listMode = 'none'
      state.flowListMode = 'none'
      return
    }
    state.invalidRules = { value: cleaned, line: lineNum }
    return
  }
  startPatchEntry(state, kv, lineNum, false)
}

function resetSection(
  state: PatchParseState,
  raw: string,
  lineNum: number,
): void {
  clearActiveContext(state)
  const kv = splitKeyValue(raw.trim())
  if (
    !kv ||
    (kv.key !== 'configDependencies' &&
      kv.key !== 'include' &&
      kv.key !== 'patchedDependencies')
  ) {
    state.section = 'none'
    return
  }
  const cleanedValue = stripYamlComment(kv.rawValue)
  if (cleanedValue === '') {
    state.section = kv.key
    return
  }
  const flowEntries = parseFlowMapEntries(kv.rawValue)
  if (flowEntries) {
    state.section = kv.key
    for (const entry of flowEntries) {
      handleEntryHeader(state, entry, lineNum, 2)
    }
    clearActiveContext(state)
  }
  state.section = 'none'
}

function consumeActiveListLine(
  state: PatchParseState,
  trimmed: string,
  indent: number,
): boolean {
  if (state.flowListMode !== 'none') {
    const chunk = parseFlowListChunk(trimmed)
    pushToActiveList(state, state.flowListMode, chunk.items)
    if (chunk.closed) {
      state.flowListMode = 'none'
    }
    return true
  }
  const isBullet = trimmed === '-' || trimmed.startsWith('- ')
  if (state.listMode !== 'none' && indent >= state.listKeyIndent && isBullet) {
    const item = stripInlineCommentAndQuotes(trimmed.slice(1))
    if (item) {
      pushToActiveList(state, state.listMode, [item])
    }
    return true
  }
  if (indent <= state.listKeyIndent) {
    state.listMode = 'none'
  }
  return false
}

function processPatchConfigLine(
  state: PatchParseState,
  raw: string,
  lineNum: number,
): void {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('#') || CONFLICT_RE.test(trimmed)) {
    return
  }
  const indent = countIndent(raw)
  if (indent === 0) {
    resetSection(state, raw, lineNum)
    return
  }
  if (
    state.section === 'none' ||
    consumeActiveListLine(state, trimmed, indent)
  ) {
    return
  }
  const kv = splitKeyValue(trimmed)
  if (!kv) {
    return
  }
  if (state.entryIndent === -1 || indent <= state.entryIndent) {
    handleEntryHeader(state, kv, lineNum, indent)
  } else if (state.inRules) {
    if (state.ruleEntryIndent === -1 || indent <= state.ruleEntryIndent) {
      state.ruleEntryIndent = indent
      state.listMode = 'none'
      state.flowListMode = 'none'
      startPatchEntry(state, kv, lineNum, true)
    } else if (state.currentPatch) {
      handlePatchField(state, state.currentPatch, kv, lineNum, indent)
    }
  } else if (state.currentConfigDep) {
    handleConfigDepField(state, state.currentConfigDep, kv, lineNum, indent)
  } else if (state.currentPatch) {
    handlePatchField(state, state.currentPatch, kv, lineNum, indent)
  }
}

export function parseWorkspacePatchConfig(
  text: string,
): ParsedWorkspacePatchConfig {
  const lines = text.split(/\r?\n/u)
  const state: PatchParseState = {
    section: 'none',
    entryIndent: -1,
    inRules: false,
    ruleEntryIndent: -1,
    listMode: 'none',
    flowListMode: 'none',
    listKeyIndent: -1,
    configDeps: [],
    topLevelIncludes: [],
    hasRules: false,
    patches: [],
  }

  for (let index = 0, { length } = lines; index < length; index += 1) {
    processPatchConfigLine(state, lines[index]!, index + 1)
  }

  return {
    configDeps: state.configDeps,
    topLevelIncludes: state.topLevelIncludes,
    defaultUnused: state.defaultUnused,
    hasRules: state.hasRules,
    rulesLine: state.rulesLine,
    invalidRules: state.invalidRules,
    patches: state.patches,
  }
}
