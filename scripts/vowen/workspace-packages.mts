/**
 * @file Parse `packages:` patterns from `pnpm-workspace.yaml` (both YAML block
 *   lists and inline/multiline flow arrays) and resolve existing workspace
 *   member `package.json` files relative to the repository root.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const GLOB_META_RE = /[*?[\]{}]/u
const SKIP_DIRS = new Set(['.git', 'node_modules'])

export function stripYamlQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function pushFlowItem(items: string[], raw: string): void {
  const trimmed = stripYamlQuotes(raw)
  if (trimmed) {
    items.push(trimmed)
  }
}

function isFlowSeparator(ch: string, braceDepth: number): boolean {
  return (ch === ',' && braceDepth === 0) || ch === '\n' || ch === '\r'
}

export function parseYamlFlowItems(inner: string): string[] {
  const items: string[] = []
  let current = ''
  let quote: "'" | '"' | undefined
  let braceDepth = 0
  for (let i = 0, { length } = inner; i < length; i += 1) {
    const ch = inner[i]!
    if (quote) {
      if (ch === quote) {
        quote = undefined
      }
      current += ch
      continue
    }
    if (ch === '#') {
      const nl = inner.indexOf('\n', i)
      i = nl < 0 ? length : nl
      pushFlowItem(items, current)
      current = ''
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '{' || (ch === '}' && braceDepth > 0)) {
      braceDepth += ch === '{' ? 1 : -1
      current += ch
      continue
    }
    if (isFlowSeparator(ch, braceDepth)) {
      pushFlowItem(items, current)
      current = ''
      continue
    }
    current += ch
  }
  pushFlowItem(items, current)
  return items
}

export function findYamlFlowArraySpan(
  lines: readonly string[],
  headerIdx: number,
  openRe: RegExp,
): { readonly endIdx: number; readonly items: string[] } | undefined {
  const openMatch = openRe.exec(lines[headerIdx]!)
  if (!openMatch) {
    return undefined
  }
  let buf = openMatch[1] ?? ''
  let quote: "'" | '"' | undefined
  let nestedBrackets = 0
  const findClose = (chunk: string): number => {
    for (let i = 0, { length } = chunk; i < length; i += 1) {
      const ch = chunk[i]!
      if (quote) {
        if (ch === quote) {
          quote = undefined
        }
        continue
      }
      if (ch === '#') {
        return -1
      }
      if (ch === "'" || ch === '"') {
        quote = ch
        continue
      }
      if (ch === '[') {
        nestedBrackets += 1
        continue
      }
      if (ch === ']') {
        if (nestedBrackets > 0) {
          nestedBrackets -= 1
          continue
        }
        return i
      }
    }
    return -1
  }

  const firstClose = findClose(buf)
  if (firstClose >= 0) {
    return {
      endIdx: headerIdx,
      items: parseYamlFlowItems(buf.slice(0, firstClose)),
    }
  }
  for (let i = headerIdx + 1, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    const closeIdx = findClose(ln)
    if (closeIdx >= 0) {
      buf += `\n${ln.slice(0, closeIdx)}`
      return { endIdx: i, items: parseYamlFlowItems(buf) }
    }
    buf += `\n${ln}`
  }
  return undefined
}

function normalizePattern(raw: string): string {
  const negated = raw.startsWith('!')
  let body = (negated ? raw.slice(1) : raw).trim().replaceAll('\\', '/')
  while (body.startsWith('./')) {
    body = body.slice(2)
  }
  while (body.length > 1 && body.endsWith('/')) {
    body = body.slice(0, -1)
  }
  if (!body) {
    return ''
  }
  return negated ? `!${body}` : body
}

const PACKAGES_BLOCK_HEADER_RE = /^packages:\s*(?:#.*)?$/u
const PACKAGES_FLOW_OPEN_RE = /^packages:\s*\[(.*)$/u

function parseBlockPackagesList(lines: readonly string[]): string[] {
  const headerIdx = lines.findIndex(line => PACKAGES_BLOCK_HEADER_RE.test(line))
  if (headerIdx < 0) {
    return []
  }
  const results: string[] = []
  for (let i = headerIdx + 1, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    if (ln.length > 0 && !/^\s/u.test(ln) && !ln.trimStart().startsWith('#')) {
      break
    }
    const trimmed = ln.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const m = /^-\s+(['"]?)([^'"#\n]+?)\1\s*(?:#.*)?$/u.exec(trimmed)
    if (m?.[2]) {
      results.push(m[2].trim())
    }
  }
  return results
}

function parseFlowPackagesList(lines: readonly string[]): string[] {
  const headerIdx = lines.findIndex(line => PACKAGES_FLOW_OPEN_RE.test(line))
  if (headerIdx < 0) {
    return []
  }
  return (
    findYamlFlowArraySpan(lines, headerIdx, PACKAGES_FLOW_OPEN_RE)?.items ?? []
  )
}

export function parseWorkspacePackagePatterns(wsText: string): string[] {
  const lines = wsText.split(/\r?\n/u)
  const blockPatterns = parseBlockPackagesList(lines)
  const raw =
    blockPatterns.length > 0 ? blockPatterns : parseFlowPackagesList(lines)
  return raw.map(normalizePattern).filter(Boolean)
}

function consumeGlobBracketOrBrace(
  pattern: string,
  index: number,
): { readonly fragment: string; readonly nextIndex: number } | undefined {
  const ch = pattern[index]!
  if (ch === '[') {
    const closeIdx = pattern.indexOf(']', index + 1)
    if (closeIdx > index + 1) {
      let body = pattern.slice(index + 1, closeIdx)
      if (body.startsWith('!')) {
        body = `^${body.slice(1)}`
      }
      return {
        fragment: `[${body.replace(/\\/gu, '\\\\')}]`,
        nextIndex: closeIdx,
      }
    }
  }
  if (ch === '{') {
    const closeIdx = pattern.indexOf('}', index + 1)
    if (closeIdx > index + 1) {
      const parts = pattern
        .slice(index + 1, closeIdx)
        .split(',')
        .map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
      return { fragment: `(?:${parts.join('|')})`, nextIndex: closeIdx }
    }
  }
  return undefined
}

function globToRegExp(pattern: string): RegExp {
  let out = '^'
  for (let i = 0, { length } = pattern; i < length; i += 1) {
    const ch = pattern[i]!
    if (ch === '*' && pattern[i + 1] === '*') {
      out += pattern[i + 2] === '/' ? '(?:.+/)?' : '.*'
      i += pattern[i + 2] === '/' ? 2 : 1
      continue
    }
    if (
      ch === '/' &&
      pattern[i + 1] === '*' &&
      pattern[i + 2] === '*' &&
      i + 3 === pattern.length
    ) {
      out += '(?:/.*)?'
      i += 2
      continue
    }
    if (ch === '*') {
      out += '[^/]*'
      continue
    }
    if (ch === '?') {
      out += '[^/]'
      continue
    }
    const group = consumeGlobBracketOrBrace(pattern, i)
    if (group) {
      out += group.fragment
      i = group.nextIndex
      continue
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  }
  out += '$'
  return new RegExp(out, 'u')
}

function staticPrefixOf(pattern: string): string {
  const segments = pattern.split('/')
  const prefix: string[] = []
  for (const seg of segments) {
    if (GLOB_META_RE.test(seg)) {
      break
    }
    prefix.push(seg)
  }
  return prefix.join('/')
}

function walkDirs(
  rootDir: string,
  relDir: string,
  maxDepth: number,
  out: Set<string>,
): void {
  const absDir = relDir ? path.join(rootDir, relDir) : rootDir
  if (!existsSync(absDir)) {
    return
  }
  if (relDir) {
    out.add(relDir)
  }
  if (maxDepth <= 0) {
    return
  }
  let entries
  try {
    entries = readdirSync(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      SKIP_DIRS.has(entry.name) ||
      entry.name.startsWith('.')
    ) {
      continue
    }
    const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
    walkDirs(rootDir, nextRel, maxDepth - 1, out)
  }
}

function collectCandidateDirs(
  repoDir: string,
  includes: readonly string[],
): {
  readonly candidateDirs: Set<string>
  readonly exactIncludes: Set<string>
  readonly globIncludeRes: RegExp[]
} {
  const candidateDirs = new Set<string>()
  const exactIncludes = new Set<string>()
  const globIncludeRes: RegExp[] = []
  for (const pattern of includes) {
    if (pattern === '.') {
      continue
    }
    if (!GLOB_META_RE.test(pattern)) {
      exactIncludes.add(pattern)
      if (existsSync(path.join(repoDir, pattern, 'package.json'))) {
        candidateDirs.add(pattern)
      }
      continue
    }
    globIncludeRes.push(globToRegExp(pattern))
    const prefix = staticPrefixOf(pattern)
    const remaining = prefix
      ? pattern.slice(prefix.length + 1).split('/')
      : pattern.split('/')
    const maxDepth = pattern.includes('**')
      ? Number.POSITIVE_INFINITY
      : remaining.length
    walkDirs(repoDir, prefix, maxDepth, candidateDirs)
  }
  return { candidateDirs, exactIncludes, globIncludeRes }
}

export function resolveWorkspacePackageJsonPaths(
  repoDir: string,
  wsText?: string,
): string[] {
  const wsPath = path.join(repoDir, 'pnpm-workspace.yaml')
  const rawWs =
    wsText ?? (existsSync(wsPath) ? readFileSync(wsPath, 'utf8') : undefined)
  const patterns = rawWs ? parseWorkspacePackagePatterns(rawWs) : []
  if (patterns.length === 0) {
    return []
  }

  const includes = patterns.filter(p => !p.startsWith('!'))
  const excludeRes = patterns
    .filter(p => p.startsWith('!'))
    .map(p => globToRegExp(p.slice(1)))
  const { candidateDirs, exactIncludes, globIncludeRes } = collectCandidateDirs(
    repoDir,
    includes,
  )

  const result: string[] = []
  for (const relDir of candidateDirs) {
    const included =
      exactIncludes.has(relDir) || globIncludeRes.some(re => re.test(relDir))
    if (
      included &&
      !excludeRes.some(re => re.test(relDir)) &&
      existsSync(path.join(repoDir, relDir, 'package.json'))
    ) {
      result.push(`${relDir}/package.json`)
    }
  }
  return [...new Set(result)].toSorted()
}
