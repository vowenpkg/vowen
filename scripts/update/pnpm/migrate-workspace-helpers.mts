/**
 * @file Helpers for `scripts/update/pnpm/migrate-workspace.mts` codifying the
 *   pnpm 12.30.1 / 13 packageManager floor and stale workflow pin checks, plus
 *   re-exporting unpublished workspace `optionalDependencies` override helpers.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { compare as compareSemver } from '../../../.vowen/scripts/versions/compare.mts'
import { stripYamlComment } from '../../../packages/check/codify/pnpm-workspace-yaml-scan.mts'
import { extractBaseSemver } from '../../vowen/pin-policy.mts'
import {
  detectUnpublishedWorkspaceOptionalDeps,
  injectOptionalDepOverrides,
} from './migrate-workspace-optional.mts'

export { detectUnpublishedWorkspaceOptionalDeps, injectOptionalDepOverrides }

export const MIN_PNPM_13_ALIGNED_VERSION = '12.30.1'

export interface StaleWorkflowPin {
  readonly file: string
  readonly line: number
  readonly version: string
  readonly match: string
}

function readJsonSafe(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function isBelowMinVersion(version: string, minVersion: string): boolean {
  const cmp = compareSemver(version, minVersion)
  return cmp !== undefined && cmp < 0
}

export function workspaceRequiresMinPnpm1230(wsText: string): boolean {
  return (
    /^permissions\s*:/mu.test(wsText) ||
    /^\s+includeResolutionSettings\s*:\s*true\b/mu.test(wsText) ||
    /^lockfile\s*:\s*\{[^}]*\bincludeResolutionSettings\s*:\s*true\b/mu.test(
      wsText,
    )
  )
}

function bumpPnpmVersionFloor(
  map: Record<string, unknown>,
  field: string,
  label: string,
  minVersion: string,
  changes: string[],
): void {
  const raw = map[field]
  if (typeof raw !== 'string') {
    return
  }
  const parsed = extractBaseSemver(raw)
  if (!parsed || !isBelowMinVersion(parsed.version, minVersion)) {
    return
  }
  const nextPrefix =
    parsed.prefix === '>' || parsed.prefix === '=' ? '>=' : parsed.prefix
  const nextSpec = `${nextPrefix}${minVersion}`
  map[field] = nextSpec
  changes.push(`${label}->${nextSpec}`)
}

function bumpEnginesPnpmField(
  doc: Record<string, unknown>,
  minVersion: string,
  changes: string[],
): void {
  const engines = doc['engines']
  if (!engines || typeof engines !== 'object' || Array.isArray(engines)) {
    return
  }
  bumpPnpmVersionFloor(
    engines as Record<string, unknown>,
    'pnpm',
    'package.json:engines.pnpm',
    minVersion,
    changes,
  )
}

function bumpDevEnginesPnpmField(
  doc: Record<string, unknown>,
  minVersion: string,
  changes: string[],
): void {
  const devEngines = doc['devEngines']
  if (
    !devEngines ||
    typeof devEngines !== 'object' ||
    Array.isArray(devEngines)
  ) {
    return
  }
  const pm = (devEngines as Record<string, unknown>)['packageManager']
  const entries = Array.isArray(pm)
    ? pm
    : pm && typeof pm === 'object'
      ? [pm]
      : []
  for (const item of entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const entry = item as Record<string, unknown>
    if (entry['name'] === 'pnpm') {
      bumpPnpmVersionFloor(
        entry,
        'version',
        'package.json:devEngines.pnpm',
        minVersion,
        changes,
      )
    }
  }
}

export function bumpPackageJsonPnpmFloor(
  repoDir: string,
  options: {
    readonly apply: boolean
    readonly minVersion?: string | undefined
  },
): { readonly changed: boolean; readonly changes: readonly string[] } {
  const minVersion = options.minVersion ?? MIN_PNPM_13_ALIGNED_VERSION
  const pkgPath = path.join(repoDir, 'package.json')
  const doc = readJsonSafe(pkgPath)
  if (!doc) {
    return { changed: false, changes: [] }
  }
  const changes: string[] = []

  const rawPm = doc['packageManager']
  if (typeof rawPm === 'string' && rawPm.startsWith('pnpm@')) {
    const rawVer = rawPm.slice('pnpm@'.length).split('+')[0] ?? ''
    if (isBelowMinVersion(rawVer, minVersion)) {
      doc['packageManager'] = `pnpm@${minVersion}`
      changes.push(`package.json:packageManager->pnpm@${minVersion}`)
    }
  }

  bumpEnginesPnpmField(doc, minVersion, changes)
  bumpDevEnginesPnpmField(doc, minVersion, changes)

  if (changes.length === 0) {
    return { changed: false, changes: [] }
  }
  if (options.apply) {
    writeFileSync(pkgPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
  }
  return { changed: true, changes }
}

const INLINE_PNPM_AT_RE = /\bpnpm@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/gu
const PNPM_VERSION_ENV_RE =
  /\bPNPM_VERSION\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?/u
const ACTION_SETUP_RE = /(?:^|-\s+)uses\s*:\s*['"]?pnpm\/action-setup@/u
const WITH_HEADER_RE = /^with\s*:\s*$/u
const WITH_FLOW_VERSION_RE =
  /^with\s*:\s*\{[^}]*\bversion\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?/u
const VERSION_FIELD_RE =
  /^version\s*:\s*['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)['"]?\s*$/u

function checkWorkflowLineForStalePins(options: {
  readonly rel: string
  readonly codeLine: string
  readonly lineNum: number
  readonly inPnpmWithBlock: boolean
  readonly minVersion: string
  readonly stale: StaleWorkflowPin[]
}): void {
  const { rel, codeLine, lineNum, inPnpmWithBlock, minVersion, stale } = options
  for (const m of codeLine.matchAll(INLINE_PNPM_AT_RE)) {
    if (isBelowMinVersion(m[1]!, minVersion)) {
      stale.push({ file: rel, line: lineNum, version: m[1]!, match: m[0] })
    }
  }
  const envMatch = PNPM_VERSION_ENV_RE.exec(codeLine)
  if (envMatch?.[1] && isBelowMinVersion(envMatch[1], minVersion)) {
    stale.push({
      file: rel,
      line: lineNum,
      version: envMatch[1],
      match: envMatch[0],
    })
  }
  const verMatch = inPnpmWithBlock ? VERSION_FIELD_RE.exec(codeLine) : null
  if (verMatch?.[1] && isBelowMinVersion(verMatch[1], minVersion)) {
    stale.push({
      file: rel,
      line: lineNum,
      version: verMatch[1],
      match: codeLine,
    })
  }
}

interface WorkflowStepState {
  inPnpmActionStep: boolean
  stepContentIndent: number
  inPnpmWithBlock: boolean
  withIndent: number
}

function advanceWorkflowStepState(
  state: WorkflowStepState,
  codeLine: string,
  indent: number,
  options: {
    readonly rel: string
    readonly lineNum: number
    readonly minVersion: string
    readonly stale: StaleWorkflowPin[]
  },
): void {
  if (state.inPnpmWithBlock && indent <= state.withIndent) {
    state.inPnpmWithBlock = false
  }
  if (
    state.inPnpmActionStep &&
    (indent < state.stepContentIndent ||
      (indent === state.stepContentIndent && codeLine.startsWith('-')))
  ) {
    state.inPnpmActionStep = false
    state.inPnpmWithBlock = false
  }
  if (ACTION_SETUP_RE.test(codeLine)) {
    const dashPrefix = /^-\s+/u.exec(codeLine)
    state.inPnpmActionStep = true
    state.stepContentIndent = indent + (dashPrefix ? dashPrefix[0].length : 0)
    state.inPnpmWithBlock = false
    return
  }
  if (!state.inPnpmActionStep || indent !== state.stepContentIndent) {
    return
  }
  if (WITH_HEADER_RE.test(codeLine)) {
    state.inPnpmWithBlock = true
    state.withIndent = indent
    return
  }
  const flowVer = WITH_FLOW_VERSION_RE.exec(codeLine)
  if (flowVer?.[1] && isBelowMinVersion(flowVer[1], options.minVersion)) {
    options.stale.push({
      file: options.rel,
      line: options.lineNum,
      version: flowVer[1],
      match: codeLine,
    })
  }
}

function scanWorkflowLines(
  rel: string,
  text: string,
  minVersion: string,
  stale: StaleWorkflowPin[],
): void {
  const lines = text.split(/\r?\n/u)
  const state: WorkflowStepState = {
    inPnpmActionStep: false,
    stepContentIndent: -1,
    inPnpmWithBlock: false,
    withIndent: -1,
  }

  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const codeLine = stripYamlComment(line)
    if (!codeLine) {
      continue
    }
    const indent = line.length - line.trimStart().length
    advanceWorkflowStepState(state, codeLine, indent, {
      rel,
      lineNum: i + 1,
      minVersion,
      stale,
    })
    checkWorkflowLineForStalePins({
      rel,
      codeLine,
      lineNum: i + 1,
      inPnpmWithBlock: state.inPnpmWithBlock,
      minVersion,
      stale,
    })
  }
}

export function detectStaleWorkflowPnpmPins(
  repoDir: string,
  minVersion = MIN_PNPM_13_ALIGNED_VERSION,
): StaleWorkflowPin[] {
  const wfDir = path.join(repoDir, '.github/workflows')
  if (!existsSync(wfDir)) {
    return []
  }
  let files: string[]
  try {
    files = readdirSync(wfDir)
      .filter(name => /\.(?:yml|yaml)$/iu.test(name))
      .toSorted()
  } catch {
    return []
  }

  const stale: StaleWorkflowPin[] = []
  for (const name of files) {
    scanWorkflowLines(
      `.github/workflows/${name}`,
      readFileSync(path.join(wfDir, name), 'utf8'),
      minVersion,
      stale,
    )
  }
  return stale
}
