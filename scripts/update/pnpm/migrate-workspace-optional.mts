/**
 * @file Unpublished workspace-local `optionalDependencies` detection and
 *   pnpm 13 `':optional': '-'` override injection for
 *   `scripts/update/pnpm/migrate-workspace.mts`.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  detectBlockIndent,
  findBlockEnd,
  splitInlineComment,
} from '../../../packages/check/codify/pnpm-workspace-migrate-yaml.mts'
import {
  parseFlowMapEntries,
  splitKeyValue,
  stripInlineCommentAndQuotes,
} from '../../../packages/check/codify/pnpm-workspace-yaml-scan.mts'
import { extractBaseSemver } from '../../vowen/pin-policy.mts'
import { resolveWorkspacePackageJsonPaths } from '../../vowen/workspace-packages.mts'

const PROTOCOL_PREFIXES = [
  'workspace:',
  'catalog:',
  'file:',
  'link:',
  'npm:',
  'git+',
  'http://',
  'https://',
]

const PLATFORM_SUFFIX_RE =
  /(?:^|-)(?:darwin|linux|win32|windows|freebsd|openbsd|netbsd|sunos|aix|android|openharmony|wasm32)(?:-|$)|-(?:arm64|x64|ia32|amd64|gnu|musl|msvc|eabihf|wasi|wasip1)$/u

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

function isProtocolSpec(spec: string): boolean {
  return PROTOCOL_PREFIXES.some(prefix => spec.startsWith(prefix))
}

function collectLockfileResolvedPackages(repoDir: string): Set<string> {
  const lockPath = path.join(repoDir, 'pnpm-lock.yaml')
  const resolved = new Set<string>()
  if (!existsSync(lockPath)) {
    return resolved
  }
  const lines = readFileSync(lockPath, 'utf8').split(/\r?\n/u)
  let inPackages = false
  for (const line of lines) {
    if (/^packages:\s*$/u.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages && line.length > 0 && !/^\s/u.test(line)) {
      break
    }
    if (!inPackages) {
      continue
    }
    const m = /^ {2}['"]?([^'":\s][^'":]*?)['"]?\s*:\s*$/u.exec(line)
    if (!m?.[1]) {
      continue
    }
    const rawKey = m[1]
    const searchFrom = rawKey.startsWith('@')
      ? Math.max(rawKey.indexOf('/') + 1, 1)
      : 0
    const atIdx = rawKey.indexOf('@', searchFrom)
    if (atIdx > 0) {
      resolved.add(rawKey.slice(0, atIdx))
    }
  }
  return resolved
}

function extractLocalCompanionPrefixes(
  pkgDoc: Readonly<Record<string, unknown>>,
): { readonly prefixes: string[]; readonly hasNapi: boolean } {
  const prefixes: string[] = []
  const pkgName =
    typeof pkgDoc['name'] === 'string' ? pkgDoc['name'].trim() : ''
  if (pkgName) {
    prefixes.push(pkgName)
  }
  const napi = pkgDoc['napi']
  const hasNapi = Boolean(
    napi && typeof napi === 'object' && !Array.isArray(napi),
  )
  if (hasNapi) {
    const napiObj = napi as Record<string, unknown>
    const napiPkg = napiObj['package']
    if (napiPkg && typeof napiPkg === 'object' && !Array.isArray(napiPkg)) {
      const napiPkgName = (napiPkg as Record<string, unknown>)['name']
      if (typeof napiPkgName === 'string' && napiPkgName.trim()) {
        prefixes.push(napiPkgName.trim())
      }
    }
    const binaryName = napiObj['binaryName']
    if (typeof binaryName === 'string' && binaryName.trim()) {
      const scopeMatch = /^(@[^/]+)\//u.exec(pkgName)
      prefixes.push(
        scopeMatch?.[1]
          ? `${scopeMatch[1]}/${binaryName.trim()}`
          : binaryName.trim(),
      )
    }
  }
  return { prefixes: [...new Set(prefixes)], hasNapi }
}

function isUnpublishedCompanionOptionalDep(options: {
  readonly optName: string
  readonly rawSpec: unknown
  readonly pkgVersion: string
  readonly prefixes: readonly string[]
  readonly hasNapi: boolean
  readonly workspaceNames: ReadonlySet<string>
  readonly lockResolved: ReadonlySet<string>
}): boolean {
  const {
    optName,
    rawSpec,
    pkgVersion,
    prefixes,
    hasNapi,
    workspaceNames,
    lockResolved,
  } = options
  if (
    typeof rawSpec !== 'string' ||
    isProtocolSpec(rawSpec) ||
    workspaceNames.has(optName) ||
    lockResolved.has(optName)
  ) {
    return false
  }
  const matchesPrefix = prefixes.some(
    prefix =>
      optName.startsWith(`${prefix}-`) && PLATFORM_SUFFIX_RE.test(optName),
  )
  if (!matchesPrefix) {
    return false
  }
  const optBase = extractBaseSemver(rawSpec)?.version
  return hasNapi || Boolean(pkgVersion && optBase === pkgVersion)
}

function collectUnpublishedForPackage(
  doc: Readonly<Record<string, unknown>>,
  workspaceNames: ReadonlySet<string>,
  lockResolved: ReadonlySet<string>,
  unpublished: Set<string>,
): void {
  const optDeps = doc['optionalDependencies']
  if (!optDeps || typeof optDeps !== 'object' || Array.isArray(optDeps)) {
    return
  }
  const pkgVersion =
    typeof doc['version'] === 'string' ? doc['version'].trim() : ''
  const { prefixes, hasNapi } = extractLocalCompanionPrefixes(doc)
  if (prefixes.length === 0) {
    return
  }
  for (const [optName, rawSpec] of Object.entries(
    optDeps as Record<string, unknown>,
  )) {
    if (
      isUnpublishedCompanionOptionalDep({
        optName,
        rawSpec,
        pkgVersion,
        prefixes,
        hasNapi,
        workspaceNames,
        lockResolved,
      })
    ) {
      unpublished.add(optName)
    }
  }
}

export function detectUnpublishedWorkspaceOptionalDeps(
  repoDir: string,
  wsText: string,
): string[] {
  const relPaths = [
    ...(existsSync(path.join(repoDir, 'package.json')) ? ['package.json'] : []),
    ...resolveWorkspacePackageJsonPaths(repoDir, wsText),
  ]
  const docs: Array<Readonly<Record<string, unknown>>> = []
  const workspaceNames = new Set<string>()
  for (const rel of relPaths) {
    const doc = readJsonSafe(path.join(repoDir, rel))
    if (!doc) {
      continue
    }
    docs.push(doc)
    if (typeof doc['name'] === 'string' && doc['name'].trim()) {
      workspaceNames.add(doc['name'].trim())
    }
  }

  const lockResolved = collectLockfileResolvedPackages(repoDir)
  const unpublished = new Set<string>()
  for (const doc of docs) {
    collectUnpublishedForPackage(doc, workspaceNames, lockResolved, unpublished)
  }
  return [...unpublished].toSorted()
}

function formatYamlOverrideKey(key: string): string {
  if (/^[A-Za-z0-9._/-]+$/u.test(key) && !key.startsWith('@')) {
    return key
  }
  return `'${key.replaceAll("'", "''")}'`
}

function formatYamlOverrideValue(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed
  }
  const unquoted = stripInlineCommentAndQuotes(trimmed)
  if (!unquoted || /[:#[\]{},&*!|>'"%@`-]/u.test(unquoted)) {
    return `'${unquoted.replaceAll("'", "''")}'`
  }
  return unquoted
}

function collectExistingOverrideKeys(
  lines: readonly string[],
  overridesIdx: number,
): Set<string> {
  const keys = new Set<string>()
  if (overridesIdx === -1) {
    return keys
  }
  const headerMatch = /^overrides\s*:(.*)$/u.exec(lines[overridesIdx]!)
  if (headerMatch?.[1]) {
    const flowEntries = parseFlowMapEntries(headerMatch[1])
    if (flowEntries) {
      for (const entry of flowEntries) {
        keys.add(entry.key)
      }
      return keys
    }
  }
  const blockEnd = findBlockEnd(lines, overridesIdx)
  for (let i = overridesIdx + 1; i < blockEnd; i += 1) {
    const trimmed = lines[i]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const kv = splitKeyValue(trimmed)
    if (kv?.key) {
      keys.add(kv.key)
    }
  }
  return keys
}

function spliceOverrideEntries(
  lines: readonly string[],
  overridesIdx: number,
  missing: readonly string[],
): string[] | undefined {
  const next = [...lines]
  if (overridesIdx === -1) {
    while (next.length > 0 && next[next.length - 1] === '') {
      next.pop()
    }
    next.push('overrides:', ...missing.map(dep => `  '${dep}:optional': '-'`))
    return next
  }
  const headerMatch = /^overrides\s*:(.*)$/u.exec(next[overridesIdx]!)!
  const { value: headerVal, comment: headerComment } = splitInlineComment(
    headerMatch[1]!,
  )
  if (headerVal === '{}') {
    return next.toSpliced(
      overridesIdx,
      1,
      `overrides:${headerComment}`,
      ...missing.map(dep => `  '${dep}:optional': '-'`),
    )
  }
  const flowEntries = headerVal ? parseFlowMapEntries(headerVal) : undefined
  if (flowEntries) {
    return next.toSpliced(
      overridesIdx,
      1,
      `overrides:${headerComment}`,
      ...flowEntries.map(
        entry =>
          `  ${formatYamlOverrideKey(entry.key)}: ${formatYamlOverrideValue(entry.rawValue)}`,
      ),
      ...missing.map(dep => `  '${dep}:optional': '-'`),
    )
  }
  if (!headerVal) {
    const blockEnd = findBlockEnd(next, overridesIdx)
    const indent = detectBlockIndent(next, overridesIdx, blockEnd, '  ')
    return next.toSpliced(
      blockEnd,
      0,
      ...missing.map(dep => `${indent}'${dep}:optional': '-'`),
    )
  }
  return undefined
}

export function injectOptionalDepOverrides(
  wsText: string,
  optionalDeps: readonly string[],
): { readonly updated: string; readonly added: readonly string[] } {
  if (optionalDeps.length === 0) {
    return { updated: wsText, added: [] }
  }
  const eol = wsText.includes('\r\n') ? '\r\n' : '\n'
  const hadTrailingNewline = wsText.endsWith('\n')
  const lines = wsText.split(/\r?\n/u)
  if (hadTrailingNewline && lines[lines.length - 1] === '') {
    lines.pop()
  }

  const overridesIdx = lines.findIndex(line => /^overrides\s*:/u.test(line))
  const existingKeys = collectExistingOverrideKeys(lines, overridesIdx)
  const missing = optionalDeps.filter(
    dep => !existingKeys.has(`${dep}:optional`),
  )
  if (missing.length === 0) {
    return { updated: wsText, added: [] }
  }
  const next = spliceOverrideEntries(lines, overridesIdx, missing)
  if (!next) {
    return { updated: wsText, added: [] }
  }
  return {
    updated: `${next.join(eol)}${hadTrailingNewline || next.length > 0 ? eol : ''}`,
    added: missing,
  }
}
