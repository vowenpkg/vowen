/*
 * @file Forbid internal barrel files — modules whose entire body consists of
 *   re-export statements (`export ... from '...'` / `export * from '...'`).
 *   Barrel files hide the owning leaf module, expand transitive import graphs,
 *   and obscure circular dependencies. Import leaf modules directly, and name
 *   CLI command entrypoints `run.mts` instead of `index.mts`. Public package
 *   entrypoints declared in `package.json` (`main`/`module`/`types`/`bin`/
 *   `exports`) and `.d.{ts,mts,cts}` declaration shims are allowed.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// Declaration files are ambient type shims, not runtime barrels.
const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/u
// Matches published package root index entrypoints and vendored pasta packages.
const PACKAGE_ROOT_ENTRY_RE =
  /(?:^|\/)packages\/(?:pasta\/packages\/.+|[^/]+\/(?:src\/)?index\.[cm]?[jt]s)$/u

const pkgEntryCache = new Map<string, ReadonlySet<string>>()

function toPosix(value: string): string {
  return value.replaceAll('\\', '/')
}

function collectManifestTargets(
  pkgDir: string,
  value: unknown,
  out: Set<string>,
): void {
  if (typeof value === 'string') {
    const resolved = toPosix(path.resolve(pkgDir, value))
    out.add(resolved)
    // Allow source entrypoints that compile 1:1 to declared dist/build outputs.
    if (resolved.includes('/dist/')) {
      const fromDist = resolved.replace('/dist/', '/')
      const fromDistSrc = resolved.replace('/dist/', '/src/')
      for (const candidate of [fromDist, fromDistSrc]) {
        out.add(candidate)
        out.add(candidate.replace(/\.[cm]?js$/u, '.mts'))
        out.add(candidate.replace(/\.[cm]?js$/u, '.ts'))
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectManifestTargets(pkgDir, item, out)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) {
      collectManifestTargets(pkgDir, nested, out)
    }
  }
}

function readPackageEntrypoints(pkgDir: string): ReadonlySet<string> {
  const cached = pkgEntryCache.get(pkgDir)
  if (cached) {
    return cached
  }
  const entries = new Set<string>()
  const manifestPath = path.join(pkgDir, 'package.json')
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
        string,
        unknown
      >
      for (const key of ['main', 'module', 'types', 'bin', 'exports']) {
        collectManifestTargets(pkgDir, parsed[key], entries)
      }
    } catch {
      // Unparseable package.json is handled by manifest validators.
    }
  }
  pkgEntryCache.set(pkgDir, entries)
  return entries
}

function isDeclaredPackageEntrypoint(filename: string): boolean {
  if (!path.isAbsolute(filename)) {
    return false
  }
  const normalized = toPosix(path.resolve(filename))
  let currentDir = path.dirname(filename)
  for (let depth = 0; depth < 6; depth += 1) {
    const manifestPath = path.join(currentDir, 'package.json')
    if (existsSync(manifestPath)) {
      if (readPackageEntrypoints(currentDir).has(normalized)) {
        return true
      }
      // Stop at the nearest enclosing package boundary.
      return false
    }
    const parent = path.dirname(currentDir)
    if (parent === currentDir) {
      break
    }
    currentDir = parent
  }
  return false
}

function isAllowedBarrelPath(filename: string): boolean {
  if (!filename) {
    return false
  }
  const normalized = toPosix(filename)
  if (DECLARATION_FILE_RE.test(normalized)) {
    return true
  }
  if (PACKAGE_ROOT_ENTRY_RE.test(normalized)) {
    return true
  }
  return isDeclaredPackageEntrypoint(filename)
}

function isDirectiveStatement(statement: AstNode): boolean {
  if (statement.type !== 'ExpressionStatement') {
    return false
  }
  return (
    'directive' in statement &&
    typeof statement.directive === 'string' &&
    statement.directive.length > 0
  )
}

function isReexportStatement(statement: AstNode): boolean {
  if (statement.type === 'ExportAllDeclaration') {
    return true
  }
  if (statement.type === 'ExportNamedDeclaration') {
    const source = 'source' in statement ? statement.source : undefined
    return source !== null && source !== undefined
  }
  return false
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      category: 'Best Practices',
      description:
        'Disallow internal barrel files that only re-export from other modules.',
      recommended: true,
    },
    messages: {
      barrelFile:
        'Avoid internal barrel files that only re-export from other modules; import leaf modules directly (or name CLI entrypoints `run.mts`).',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (isAllowedBarrelPath(filename)) {
      return { __proto__: null }
    }
    return {
      __proto__: null,
      Program(node: AstNode<'Program'>): void {
        let reexportCount = 0
        let firstReexport: AstNode | undefined
        for (const statement of node.body) {
          if (
            statement.type === 'EmptyStatement' ||
            isDirectiveStatement(statement)
          ) {
            continue
          }
          if (!isReexportStatement(statement)) {
            return
          }
          firstReexport ??= statement
          reexportCount += 1
        }
        if (reexportCount > 0 && firstReexport) {
          context.report({
            node: firstReexport,
            messageId: 'barrelFile',
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
