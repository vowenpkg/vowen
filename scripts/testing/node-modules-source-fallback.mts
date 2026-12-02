import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TS_EXT_RE = /\.[cm]?ts$/u
const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`

function findPackageJson(
  startDir: string,
): { readonly dir: string; readonly pkg: Record<string, unknown> } | undefined {
  let dir = startDir
  while (true) {
    const candidate = path.join(dir, 'package.json')
    if (existsSync(candidate)) {
      return {
        dir,
        pkg: JSON.parse(readFileSync(candidate, 'utf8')) as Record<
          string,
          unknown
        >,
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      return undefined
    }
    dir = parent
  }
}

export function resolveConditionalTarget(
  entry: unknown,
  conditions: ReadonlySet<string>,
): string | undefined {
  if (typeof entry === 'string') {
    return TS_EXT_RE.test(entry) ? undefined : entry
  }
  if (Array.isArray(entry)) {
    for (const candidate of entry) {
      const target = resolveConditionalTarget(candidate, conditions)
      if (target) {
        return target
      }
    }
    return undefined
  }
  if (!entry || typeof entry !== 'object') {
    return undefined
  }
  for (const [key, value] of Object.entries(entry)) {
    if (conditions.has(key)) {
      const target = resolveConditionalTarget(value, conditions)
      if (target) {
        return target
      }
    }
  }
  return undefined
}

export function resolveExportSubpath(specifier: string): string | undefined {
  if (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier.startsWith('/') ||
    specifier.startsWith('file:') ||
    specifier.startsWith('#')
  ) {
    return undefined
  }
  const parts = specifier.split('/')
  if (specifier.startsWith('@') && parts.length < 2) {
    return undefined
  }
  const subpath = specifier.startsWith('@')
    ? parts.slice(2).join('/')
    : parts.slice(1).join('/')
  return subpath ? `./${subpath}` : '.'
}

function matchExportPattern(
  exportsObj: Record<string, unknown>,
  exportKey: string,
): { readonly match: string; readonly value: unknown } | undefined {
  const candidates: Array<{
    readonly match: string
    readonly prefixLen: number
    readonly suffixLen: number
    readonly value: unknown
  }> = []
  for (const [pattern, value] of Object.entries(exportsObj)) {
    if (!pattern.includes('*')) {
      continue
    }
    const starIndex = pattern.indexOf('*')
    if (pattern.includes('*', starIndex + 1)) {
      continue
    }
    const prefix = pattern.slice(0, starIndex)
    const suffix = pattern.slice(starIndex + 1)
    if (
      exportKey.startsWith(prefix) &&
      exportKey.endsWith(suffix) &&
      exportKey.length >= prefix.length + suffix.length
    ) {
      const match =
        suffix.length > 0
          ? exportKey.slice(prefix.length, -suffix.length)
          : exportKey.slice(prefix.length)
      candidates.push({
        match,
        prefixLen: prefix.length,
        suffixLen: suffix.length,
        value,
      })
    }
  }
  if (candidates.length === 0) {
    return undefined
  }
  const best = candidates.toSorted(
    (a, b) => b.prefixLen - a.prefixLen || b.suffixLen - a.suffixLen,
  )[0]!
  return { match: best.match, value: best.value }
}

function resolveExportsObjectFallback(
  exportsObj: Record<string, unknown>,
  exportKey: string,
  conditions: ReadonlySet<string>,
): string | undefined {
  const isSubpathMap = Object.keys(exportsObj).some(key => key.startsWith('.'))
  if (!isSubpathMap) {
    return exportKey === '.'
      ? resolveConditionalTarget(exportsObj, conditions)
      : undefined
  }
  if (Object.hasOwn(exportsObj, exportKey)) {
    return resolveConditionalTarget(
      Reflect.get(exportsObj, exportKey),
      conditions,
    )
  }
  const patternMatch = matchExportPattern(exportsObj, exportKey)
  if (!patternMatch) {
    return undefined
  }
  const resolved = resolveConditionalTarget(patternMatch.value, conditions)
  if (!resolved) {
    return undefined
  }
  const substituted = resolved.replaceAll('*', patternMatch.match)
  return TS_EXT_RE.test(substituted) ? undefined : substituted
}

export function resolvePackageFallback(
  pkg: Record<string, unknown>,
  exportKey: string,
  activeConditions?: readonly string[] | undefined,
): string | undefined {
  const conditions = new Set(
    (activeConditions ?? ['node', 'import']).filter(
      condition => condition !== 'source',
    ),
  )
  conditions.add('default')

  const exportsField = pkg['exports']
  if (typeof exportsField === 'string') {
    return exportKey === '.' && !TS_EXT_RE.test(exportsField)
      ? exportsField
      : undefined
  }
  if (exportsField && typeof exportsField === 'object') {
    return resolveExportsObjectFallback(
      exportsField as Record<string, unknown>,
      exportKey,
      conditions,
    )
  }
  if (exportKey !== '.') {
    return undefined
  }
  const preferMain = conditions.has('require') && !conditions.has('import')
  const fields = preferMain ? ['main', 'module'] : ['module', 'main']
  for (const field of fields) {
    const value = pkg[field]
    if (typeof value === 'string' && !TS_EXT_RE.test(value)) {
      return value
    }
  }
  return undefined
}

export function resolveNodeModulesFallback(
  specifier: string,
  resolvedUrl: string,
  activeConditions?: readonly string[] | undefined,
): string | undefined {
  const exportKey = resolveExportSubpath(specifier)
  if (!exportKey) {
    return undefined
  }
  let parsedUrl: URL
  let realPath: string
  try {
    parsedUrl = new URL(resolvedUrl)
    realPath = realpathSync(fileURLToPath(parsedUrl))
  } catch {
    return undefined
  }
  if (!realPath.includes(NODE_MODULES_SEGMENT)) {
    return undefined
  }
  const found = findPackageJson(path.dirname(realPath))
  if (!found) {
    return undefined
  }
  const fallback = resolvePackageFallback(
    found.pkg,
    exportKey,
    activeConditions,
  )
  if (!fallback || TS_EXT_RE.test(fallback)) {
    return undefined
  }
  const fallbackUrl = pathToFileURL(path.resolve(found.dir, fallback))
  fallbackUrl.search = parsedUrl.search
  fallbackUrl.hash = parsedUrl.hash
  return fallbackUrl.href
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (!resolved.url?.startsWith('file://')) {
      return resolved
    }
    let pathname: string
    try {
      pathname = new URL(resolved.url).pathname
    } catch {
      return resolved
    }
    if (!TS_EXT_RE.test(pathname)) {
      return resolved
    }
    const fallbackUrl = resolveNodeModulesFallback(
      specifier,
      resolved.url,
      context.conditions,
    )
    return fallbackUrl ? { shortCircuit: true, url: fallbackUrl } : resolved
  },
})
