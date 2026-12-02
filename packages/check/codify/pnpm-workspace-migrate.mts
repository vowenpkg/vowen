#!/usr/bin/env node
/**
 * @file Deterministic pnpm 13-aligned `pnpm-workspace.yaml` migrator:
 *   rewrites removed `allowBuilds:` entries to `permissions:<pkg>.build`,
 *   rewrites `enableGlobalVirtualStore:` to `virtualStoreType:`, and injects
 *   pnpm 13 default keys (`autoDedupe`, `failIfNoMatch`,
 *   `lockfile.includeResolutionSettings`) without migrating away from pnpm 12.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  collectExistingPermissions,
  detectBlockIndent,
  findBlockEnd,
  parseBlockBuildEntries,
  parseFlowBuildEntries,
  renderPermissionEntries,
  splitInlineComment,
  unquoteYamlKey,
} from './pnpm-workspace-migrate-yaml.mts'
import type {
  ExistingPermissionBlock,
  ParsedBuildEntry,
} from './pnpm-workspace-migrate-yaml.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export interface PnpmWorkspaceMigrationResult {
  readonly changed: boolean
  readonly updated: string
  readonly changes: readonly string[]
}

const TOP_KEY_RE = /^([a-zA-Z0-9_-]+)\s*:(.*)$/u

function rewriteVirtualStore(
  lines: string[],
  changes: string[],
): string[] {
  const hasVirtualStoreType = lines.some(line =>
    /^virtualStoreType\s*:/u.test(line),
  )
  const next: string[] = []
  for (const line of lines) {
    const match = /^enableGlobalVirtualStore\s*:(.*)$/u.exec(line)
    if (!match) {
      next.push(line)
      continue
    }
    if (hasVirtualStoreType) {
      changes.push('remove-duplicate-enableGlobalVirtualStore')
      continue
    }
    const { value, comment } = splitInlineComment(match[1]!)
    const unquoted = unquoteYamlKey(value).toLowerCase()
    const mapped = unquoted === 'false' ? 'project' : 'global'
    next.push(`virtualStoreType: ${mapped}${comment}`)
    changes.push(`enableGlobalVirtualStore->virtualStoreType:${mapped}`)
  }
  return next
}

function rewriteAllowBuilds(
  lines: string[],
  changes: string[],
): string[] {
  const allowIdx = lines.findIndex(line => /^allowBuilds\s*:/u.test(line))
  if (allowIdx === -1) {
    return lines
  }
  const headerMatch = /^allowBuilds\s*:(.*)$/u.exec(lines[allowIdx]!)!
  const { value: headerVal, comment: headerComment } = splitInlineComment(
    headerMatch[1]!,
  )
  const blockEnd = findBlockEnd(lines, allowIdx)
  let entries: ParsedBuildEntry[] | undefined
  let trailingComments: readonly string[] = []
  if (headerVal) {
    entries = parseFlowBuildEntries(headerVal)
    if (entries === undefined) {
      return lines
    }
  } else {
    const parsed = parseBlockBuildEntries(lines.slice(allowIdx + 1, blockEnd))
    if (!parsed.ok) {
      return lines
    }
    entries = parsed.entries
    trailingComments = parsed.trailingComments
  }

  if (entries.length === 0) {
    changes.push('remove-empty-allowBuilds')
    return [
      ...lines.slice(0, allowIdx),
      ...trailingComments,
      ...lines.slice(blockEnd),
    ]
  }

  const permIdx = lines.findIndex(line => /^permissions\s*:/u.test(line))
  if (permIdx === -1) {
    const rendered = [
      `permissions:${headerComment}`,
      ...renderPermissionEntries(entries, new Set()),
      ...trailingComments,
    ]
    changes.push('allowBuilds->permissions')
    return [...lines.slice(0, allowIdx), ...rendered, ...lines.slice(blockEnd)]
  }

  const permHeaderMatch = /^permissions\s*:(.*)$/u.exec(lines[permIdx]!)!
  const { value: permVal, comment: permComment } = splitInlineComment(
    permHeaderMatch[1]!,
  )
  if (permVal && permVal !== '{}') {
    return lines
  }

  const permEnd = findBlockEnd(lines, permIdx)
  const pkgIndent =
    permVal === '{}' ? '  ' : detectBlockIndent(lines, permIdx, permEnd, '  ')
  const defaultSubIndent = `${pkgIndent}${pkgIndent}`
  const existing =
    permVal === '{}'
      ? new Map<string, ExistingPermissionBlock>()
      : collectExistingPermissions(
          lines,
          permIdx,
          permEnd,
          pkgIndent,
          defaultSubIndent,
        )
  const subIndent =
    existing.values().next().value?.subIndent ?? defaultSubIndent
  const skipKeys = new Set(existing.keys())

  const edits: Array<{
    readonly start: number
    readonly order: number
    readonly deleteCount: number
    readonly insert: readonly string[]
  }> = [
    { start: allowIdx, order: 2, deleteCount: blockEnd - allowIdx, insert: [] },
  ]

  if (permVal === '{}') {
    edits.push({
      start: permIdx,
      order: 0,
      deleteCount: 1,
      insert: [
        `permissions:${permComment}`,
        ...renderPermissionEntries(entries, skipKeys, pkgIndent, subIndent),
        ...trailingComments,
      ],
    })
  } else {
    for (const entry of entries) {
      const existingPkg = existing.get(entry.normalizedKey)
      if (!existingPkg || existingPkg.hasBuild) {
        continue
      }
      if (existingPkg.headerVal === '{}') {
        edits.push({
          start: existingPkg.headerIdx,
          order: 0,
          deleteCount: 1,
          insert: [
            `${pkgIndent}${entry.key}:${existingPkg.headerComment}`,
            `${existingPkg.subIndent}build: ${entry.value}${entry.inlineComment}`,
          ],
        })
      } else if (
        existingPkg.headerVal.startsWith('{') &&
        existingPkg.headerVal.endsWith('}')
      ) {
        const inner = existingPkg.headerVal.slice(1, -1).trim()
        const updatedFlow = inner
          ? `{ ${inner}, build: ${entry.value} }`
          : `{ build: ${entry.value} }`
        edits.push({
          start: existingPkg.headerIdx,
          order: 0,
          deleteCount: 1,
          insert: [
            `${pkgIndent}${entry.key}: ${updatedFlow}${existingPkg.headerComment}`,
          ],
        })
      } else if (!existingPkg.headerVal) {
        edits.push({
          start: existingPkg.endIdx,
          order: 0,
          deleteCount: 0,
          insert: [
            `${existingPkg.subIndent}build: ${entry.value}${entry.inlineComment}`,
          ],
        })
      }
    }
    const appended = [
      ...renderPermissionEntries(entries, skipKeys, pkgIndent, subIndent),
      ...trailingComments,
    ]
    if (appended.length > 0) {
      edits.push({ start: permEnd, order: 1, deleteCount: 0, insert: appended })
    }
  }

  changes.push('merge-allowBuilds->permissions')
  // Apply edits in descending start/order so earlier indices stay valid and
  // same-position trailing appends land after in-block property insertions.
  const orderedEdits = edits.toSorted(
    (a, b) => b.start - a.start || b.order - a.order,
  )
  let out = [...lines]
  for (const edit of orderedEdits) {
    out = out.toSpliced(edit.start, edit.deleteCount, ...edit.insert)
  }
  return out
}

function ensurePnpm13Defaults(
  lines: string[],
  changes: string[],
): string[] {
  let out = [...lines]
  const hasTopKey = (key: string): boolean =>
    out.some(line => {
      const m = TOP_KEY_RE.exec(line)
      return m?.[1] === key
    })

  const trailingDefaults: string[] = []
  if (!hasTopKey('autoDedupe')) {
    trailingDefaults.push('autoDedupe: true')
    changes.push('inject:autoDedupe')
  }
  if (!hasTopKey('failIfNoMatch')) {
    trailingDefaults.push('failIfNoMatch: true')
    changes.push('inject:failIfNoMatch')
  }

  const lockfileIdx = out.findIndex(line => /^lockfile\s*:/u.test(line))
  if (lockfileIdx === -1) {
    trailingDefaults.push('lockfile:', '  includeResolutionSettings: true')
    changes.push('inject:lockfile.includeResolutionSettings')
  } else {
    const headerMatch = /^lockfile\s*:(.*)$/u.exec(out[lockfileIdx]!)!
    const { value: headerVal, comment: headerComment } = splitInlineComment(
      headerMatch[1]!,
    )
    const lowerScalar = unquoteYamlKey(headerVal).toLowerCase()
    if (headerVal === '{}' || lowerScalar === 'true') {
      out = out.toSpliced(
        lockfileIdx,
        1,
        `lockfile:${headerComment}`,
        '  includeResolutionSettings: true',
      )
      changes.push('inject:lockfile.includeResolutionSettings')
    } else if (headerVal.startsWith('{') && headerVal.endsWith('}')) {
      if (!/\bincludeResolutionSettings\s*:/u.test(headerVal)) {
        const inner = headerVal.slice(1, -1).trim()
        const updatedFlow = inner
          ? `{ ${inner}, includeResolutionSettings: true }`
          : '{ includeResolutionSettings: true }'
        out[lockfileIdx] = `lockfile: ${updatedFlow}${headerComment}`
        changes.push('inject:lockfile.includeResolutionSettings')
      }
    } else if (!headerVal) {
      const lockEnd = findBlockEnd(out, lockfileIdx)
      const lockIndent = detectBlockIndent(out, lockfileIdx, lockEnd, '  ')
      const hasSetting = out
        .slice(lockfileIdx + 1, lockEnd)
        .some(
          line =>
            line.startsWith(lockIndent) &&
            /^includeResolutionSettings\s*:/u.test(
              line.slice(lockIndent.length),
            ),
        )
      if (!hasSetting) {
        out = out.toSpliced(
          lockEnd,
          0,
          `${lockIndent}includeResolutionSettings: true`,
        )
        changes.push('inject:lockfile.includeResolutionSettings')
      }
    }
  }

  if (trailingDefaults.length > 0) {
    while (out.length > 0 && out[out.length - 1] === '') {
      out.pop()
    }
    out.push(...trailingDefaults)
  }
  return out
}

export function migratePnpmWorkspaceText(
  text: string,
  options: { readonly injectDefaults?: boolean | undefined } = {},
): PnpmWorkspaceMigrationResult {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const hadTrailingNewline = text.endsWith('\n')
  const rawLines = text.split(/\r?\n/u)
  if (hadTrailingNewline && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const changes: string[] = []
  let lines = rewriteVirtualStore(rawLines, changes)
  lines = rewriteAllowBuilds(lines, changes)
  if (options.injectDefaults !== false) {
    lines = ensurePnpm13Defaults(lines, changes)
  }

  if (changes.length === 0) {
    return { changed: false, updated: text, changes: [] }
  }
  const updated = `${lines.join(eol)}${hadTrailingNewline || lines.length > 0 ? eol : ''}`
  return {
    changed: updated !== text,
    updated,
    changes,
  }
}

export function migratePnpmWorkspaceFile(
  rootDir = REPO_ROOT,
  options: {
    readonly dryRun?: boolean | undefined
    readonly injectDefaults?: boolean | undefined
  } = {},
): PnpmWorkspaceMigrationResult & { readonly present: boolean } {
  const wsPath = path.resolve(rootDir, 'pnpm-workspace.yaml')
  if (!existsSync(wsPath)) {
    return { present: false, changed: false, updated: '', changes: [] }
  }
  const raw = readFileSync(wsPath, 'utf8')
  const res = migratePnpmWorkspaceText(raw, {
    injectDefaults: options.injectDefaults,
  })
  if (res.changed && !options.dryRun) {
    writeFileSync(wsPath, res.updated, 'utf8')
  }
  return { present: true, ...res }
}

export function runMigratePnpmWorkspaceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const dryRun = args.includes('--dry-run') || args.includes('--check')
  const noDefaults = args.includes('--no-defaults')
  const res = migratePnpmWorkspaceFile(rootDir, {
    dryRun,
    injectDefaults: !noDefaults,
  })
  if (args.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          present: res.present,
          dryRun,
          changed: res.changed,
          changes: res.changes,
        },
        null,
        2,
      ),
    )
  } else if (!res.present) {
    console.log('No pnpm-workspace.yaml present.')
  } else if (!res.changed) {
    console.log('pnpm-workspace.yaml is already pnpm 13-aligned.')
  } else {
    const verb = dryRun ? 'Would migrate' : 'Migrated'
    console.log(`${verb} pnpm-workspace.yaml (${res.changes.join(', ')}).`)
  }
  return 0
}

const meta: ScriptMeta = {
  describe:
    'Migrate pnpm-workspace.yaml to pnpm 13-aligned settings (permissions:, virtualStoreType:, and pnpm 13 defaults)',
  help: 'Usage: node packages/check/codify/pnpm-workspace-migrate.mts [--dry-run|--check] [--no-defaults] [--json]',
  json: 'native',
  intents: [
    'migrate pnpm workspace to pnpm 13',
    'rewrite allowBuilds to permissions in pnpm-workspace.yaml',
  ],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runMigratePnpmWorkspaceCli, meta)
}
