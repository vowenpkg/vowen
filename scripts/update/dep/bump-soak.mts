/**
 * @file Strictly idempotent `minimumReleaseAgeExclude` YAML synchronization
 *   helpers for canonical `.config/pnpm-workspace.vowen.yaml` and repo
 *   `pnpm-workspace.yaml` files.
 */

import { findYamlFlowArraySpan } from '../../vowen/workspace-packages.mts'

export interface SoakReleaseSpec {
  readonly needsSoakExclude: boolean
  readonly soakEntries: readonly string[]
  readonly publishedDate: string
  readonly removableDate: string
}

const CANONICAL_SOAK_HEADER_RE = /^minimumReleaseAgeExclude:\s*(?:#.*)?$/u
const REPO_SOAK_HEADER_RE = /^minimumReleaseAgeExclude:/u
const REPO_SOAK_FLOW_OPEN_RE = /^minimumReleaseAgeExclude:\s*\[(.*)$/u
const CANONICAL_ENTRY_RE =
  /^(\s*['"]?([^'":]+)@([^'":\s@]+)['"]?\s*:\s*)(['"]?)([^'"#\s]+)(\4)(\s*(?:#.*)?)$/u
const REPO_ENTRY_RE = /^(\s*-\s+)(['"]?)([^'"#\n]+?)\2(\s*(?:#.*)?)$/u

function parseRepoSpec(
  rawSpec: string,
): { readonly pkgName: string; readonly versions: string[] } | undefined {
  const trimmed = rawSpec.trim()
  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex <= 0) {
    return undefined
  }
  const pkgName = trimmed.slice(0, atIndex).trim()
  const versions = trimmed
    .slice(atIndex + 1)
    .split('||')
    .map(v => v.trim())
    .filter(Boolean)
  if (!pkgName || versions.length === 0) {
    return undefined
  }
  return { pkgName, versions }
}

function formatRepoExcludeItem(entry: string): string {
  const needsQuote = entry.startsWith('@') || entry.includes(' ')
  return needsQuote ? `  - '${entry}'` : `  - ${entry}`
}

function findBlockEnd(lines: readonly string[], headerIdx: number): number {
  let i = headerIdx + 1
  for (; i < lines.length; i += 1) {
    const ln = lines[i]!
    if (ln.length > 0 && !/^\s/u.test(ln) && !ln.trimStart().startsWith('#')) {
      break
    }
  }
  return i
}

function findLogicalBlockInsertIndex(
  lines: readonly string[],
  headerIdx: number,
  blockEnd: number,
  removedIndices: ReadonlySet<number>,
): number {
  let idx = blockEnd
  while (idx > headerIdx + 1) {
    const prevIdx = idx - 1
    if (removedIndices.has(prevIdx)) {
      idx = prevIdx
      continue
    }
    const prev = lines[prevIdx]!
    const isBlank = prev.trim().length === 0
    const isUnindentedComment =
      !/^\s/u.test(prev) && prev.trimStart().startsWith('#')
    if (isBlank || isUnindentedComment) {
      idx = prevIdx
      continue
    }
    break
  }
  return idx
}

function rebuildLinesWithInsert(options: {
  readonly lines: readonly string[]
  readonly removedIndices: ReadonlySet<number>
  readonly updatedLines?: ReadonlyMap<number, string> | undefined
  readonly toInsert: readonly string[]
  readonly insertAfterIdx: number
  readonly insertBeforeIdx: number
}): string {
  const {
    lines,
    removedIndices,
    updatedLines,
    toInsert,
    insertAfterIdx,
    insertBeforeIdx,
  } = options
  const out: string[] = []
  let inserted = toInsert.length === 0
  for (let i = 0, { length } = lines; i < length; i += 1) {
    if (!inserted && insertAfterIdx < 0 && i === insertBeforeIdx) {
      out.push(...toInsert)
      inserted = true
    }
    if (!removedIndices.has(i)) {
      out.push(updatedLines?.get(i) ?? lines[i]!)
    }
    if (!inserted && i === insertAfterIdx) {
      out.push(...toInsert)
      inserted = true
    }
  }
  if (!inserted) {
    out.push(...toInsert)
  }
  return out.join('\n')
}

export function pruneFamilyFromCanonicalSoak(
  yamlText: string,
  familyNames: ReadonlySet<string>,
): string {
  return syncCanonicalSoakBlock(
    yamlText,
    familyNames,
    {
      needsSoakExclude: false,
      soakEntries: [],
      publishedDate: '',
      removableDate: '',
    },
    { inCanonical: false },
  )
}

function scanCanonicalSoakLines(
  lines: readonly string[],
  headerIdx: number,
  blockEnd: number,
  familyNames: ReadonlySet<string>,
  release: SoakReleaseSpec,
): {
  readonly seenExpected: Set<string>
  readonly removedIndices: Set<number>
  readonly updatedLines: Map<number, string>
  readonly hadFamilyEntry: boolean
  readonly lastKeptFamilyIdx: number
} {
  const expectedSet = new Set(
    release.needsSoakExclude ? release.soakEntries : [],
  )
  const seenExpected = new Set<string>()
  const removedIndices = new Set<number>()
  const updatedLines = new Map<number, string>()
  let hadFamilyEntry = false
  let lastKeptFamilyIdx = -1

  for (let i = headerIdx + 1; i < blockEnd; i += 1) {
    const ln = lines[i]!
    if (ln.trimStart().startsWith('#')) {
      continue
    }
    const m = CANONICAL_ENTRY_RE.exec(ln)
    if (!m?.[2] || !m[3] || !familyNames.has(m[2])) {
      continue
    }
    hadFamilyEntry = true
    const spec = `${m[2]}@${m[3]}`
    if (!expectedSet.has(spec) || seenExpected.has(spec)) {
      removedIndices.add(i)
      continue
    }
    seenExpected.add(spec)
    lastKeptFamilyIdx = i
    if (m[5] !== release.publishedDate) {
      updatedLines.set(
        i,
        `${m[1]}${m[4]}${release.publishedDate}${m[6]}${m[7]}`,
      )
    }
  }
  return {
    seenExpected,
    removedIndices,
    updatedLines,
    hadFamilyEntry,
    lastKeptFamilyIdx,
  }
}

export function syncCanonicalSoakBlock(
  yamlText: string,
  familyNames: ReadonlySet<string>,
  release: SoakReleaseSpec,
  options: { readonly inCanonical: boolean },
): string {
  const lines = yamlText.split(/\r?\n/u)
  const headerIdx = lines.findIndex(line => CANONICAL_SOAK_HEADER_RE.test(line))
  if (headerIdx < 0) {
    return yamlText
  }
  const blockEnd = findBlockEnd(lines, headerIdx)
  const scan = scanCanonicalSoakLines(
    lines,
    headerIdx,
    blockEnd,
    familyNames,
    release,
  )
  if (!options.inCanonical && !scan.hadFamilyEntry) {
    return yamlText
  }

  const missing = release.needsSoakExclude
    ? release.soakEntries.filter(entry => !scan.seenExpected.has(entry))
    : []
  if (
    scan.removedIndices.size === 0 &&
    scan.updatedLines.size === 0 &&
    missing.length === 0
  ) {
    return yamlText
  }

  return rebuildLinesWithInsert({
    lines,
    removedIndices: scan.removedIndices,
    updatedLines: scan.updatedLines,
    toInsert: missing.map(entry => `  '${entry}': ${release.publishedDate}`),
    insertAfterIdx: scan.lastKeptFamilyIdx,
    insertBeforeIdx: findLogicalBlockInsertIndex(
      lines,
      headerIdx,
      blockEnd,
      scan.removedIndices,
    ),
  })
}

function markRepoEntryRemoved(
  lines: readonly string[],
  headerIdx: number,
  idx: number,
  removedIndices: Set<number>,
): void {
  removedIndices.add(idx)
  if (
    idx > headerIdx + 1 &&
    !removedIndices.has(idx - 1) &&
    lines[idx - 1]!.trimStart().startsWith('# published:')
  ) {
    removedIndices.add(idx - 1)
  }
}

function filterSpecVersions(
  pkgName: string,
  versions: readonly string[],
  expectedSet: ReadonlySet<string>,
  seenExpected: Set<string>,
): { readonly kept: string[]; readonly changed: boolean } {
  const kept: string[] = []
  let changed = false
  for (const v of versions) {
    const spec = `${pkgName}@${v}`
    if (!expectedSet.has(spec) || seenExpected.has(spec)) {
      changed = true
      continue
    }
    seenExpected.add(spec)
    kept.push(v)
  }
  return { kept, changed }
}

function syncRepoFlowSoakBlock(
  lines: readonly string[],
  headerIdx: number,
  span: { readonly endIdx: number; readonly items: readonly string[] },
  familyNames: ReadonlySet<string>,
  release: SoakReleaseSpec,
): string | undefined {
  const expectedSet = new Set(
    release.needsSoakExclude ? release.soakEntries : [],
  )
  const seenExpected = new Set<string>()
  const keptItems: string[] = []
  let mutated = false

  for (const item of span.items) {
    const parsed = parseRepoSpec(item)
    if (!parsed || !familyNames.has(parsed.pkgName)) {
      keptItems.push(item)
      continue
    }
    const { kept, changed } = filterSpecVersions(
      parsed.pkgName,
      parsed.versions,
      expectedSet,
      seenExpected,
    )
    if (changed) {
      mutated = true
    }
    if (kept.length > 0) {
      keptItems.push(`${parsed.pkgName}@${kept.join(' || ')}`)
    }
  }

  const missing = release.needsSoakExclude
    ? release.soakEntries.filter(entry => !seenExpected.has(entry))
    : []
  if (!mutated && missing.length === 0) {
    return undefined
  }

  const replacement: string[] =
    keptItems.length === 0 && missing.length === 0
      ? ['minimumReleaseAgeExclude: []']
      : [
          'minimumReleaseAgeExclude:',
          ...keptItems.map(formatRepoExcludeItem),
          ...missing.flatMap(entry => [
            `  # published: ${release.publishedDate} | removable: ${release.removableDate}`,
            `  - '${entry}'`,
          ]),
        ]
  return [
    ...lines.slice(0, headerIdx),
    ...replacement,
    ...lines.slice(span.endIdx + 1),
  ].join('\n')
}

export function pruneFamilyFromRepoSoak(
  yamlText: string,
  familyNames: ReadonlySet<string>,
): string {
  return syncRepoSoakBlock(yamlText, familyNames, {
    needsSoakExclude: false,
    soakEntries: [],
    publishedDate: '',
    removableDate: '',
  })
}

function scanRepoSoakLines(
  lines: readonly string[],
  headerIdx: number,
  blockEnd: number,
  familyNames: ReadonlySet<string>,
  release: SoakReleaseSpec,
): {
  readonly seenExpected: Set<string>
  readonly removedIndices: Set<number>
  readonly updatedLines: Map<number, string>
  readonly lastKeptFamilyIdx: number
  readonly remainingEntries: number
} {
  const expectedSet = new Set(
    release.needsSoakExclude ? release.soakEntries : [],
  )
  const seenExpected = new Set<string>()
  const removedIndices = new Set<number>()
  const updatedLines = new Map<number, string>()
  let lastKeptFamilyIdx = -1
  let remainingEntries = 0

  for (let i = headerIdx + 1; i < blockEnd; i += 1) {
    const ln = lines[i]!
    const m = REPO_ENTRY_RE.exec(ln)
    if (!m?.[3]) {
      continue
    }
    const parsed = parseRepoSpec(m[3])
    if (!parsed || !familyNames.has(parsed.pkgName)) {
      remainingEntries += 1
      continue
    }
    const { kept, changed } = filterSpecVersions(
      parsed.pkgName,
      parsed.versions,
      expectedSet,
      seenExpected,
    )
    if (kept.length === 0) {
      markRepoEntryRemoved(lines, headerIdx, i, removedIndices)
      continue
    }
    remainingEntries += 1
    lastKeptFamilyIdx = i
    if (changed) {
      const nextSpec = `${parsed.pkgName}@${kept.join(' || ')}`
      const quote =
        m[2] || (nextSpec.startsWith('@') || nextSpec.includes(' ') ? "'" : '')
      updatedLines.set(i, `${m[1]}${quote}${nextSpec}${quote}${m[4] ?? ''}`)
    }
  }
  return {
    seenExpected,
    removedIndices,
    updatedLines,
    lastKeptFamilyIdx,
    remainingEntries,
  }
}

export function syncRepoSoakBlock(
  yamlText: string,
  familyNames: ReadonlySet<string>,
  release: SoakReleaseSpec,
): string {
  const lines = yamlText.split(/\r?\n/u)
  const headerIdx = lines.findIndex(line => REPO_SOAK_HEADER_RE.test(line))
  if (headerIdx < 0) {
    return yamlText
  }
  const flowSpan = findYamlFlowArraySpan(
    lines,
    headerIdx,
    REPO_SOAK_FLOW_OPEN_RE,
  )
  if (flowSpan) {
    return (
      syncRepoFlowSoakBlock(lines, headerIdx, flowSpan, familyNames, release) ??
      yamlText
    )
  }

  const blockEnd = findBlockEnd(lines, headerIdx)
  const scan = scanRepoSoakLines(
    lines,
    headerIdx,
    blockEnd,
    familyNames,
    release,
  )
  const missing = release.needsSoakExclude
    ? release.soakEntries.filter(entry => !scan.seenExpected.has(entry))
    : []
  if (
    scan.removedIndices.size === 0 &&
    scan.updatedLines.size === 0 &&
    missing.length === 0
  ) {
    return yamlText
  }

  const updatedLines = new Map(scan.updatedLines)
  if (missing.length === 0 && scan.remainingEntries === 0) {
    updatedLines.set(headerIdx, 'minimumReleaseAgeExclude: []')
  }

  const toInsert: string[] = []
  for (const entry of missing) {
    toInsert.push(
      `  # published: ${release.publishedDate} | removable: ${release.removableDate}`,
      `  - '${entry}'`,
    )
  }
  return rebuildLinesWithInsert({
    lines,
    removedIndices: scan.removedIndices,
    updatedLines,
    toInsert,
    insertAfterIdx: scan.lastKeptFamilyIdx,
    insertBeforeIdx: findLogicalBlockInsertIndex(
      lines,
      headerIdx,
      blockEnd,
      scan.removedIndices,
    ),
  })
}
