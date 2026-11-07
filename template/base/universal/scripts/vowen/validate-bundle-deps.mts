/* eslint-disable no-shadow -- nested cached-length for-loops */
// Nested cached-length for-loops intentionally reuse `i`/`length` names for the
// keel-wide cached-loop idiom; renaming would diverge from the codebase
// pattern.
/**
 * @file Validates that bundled vs external dependencies are correctly declared
 *   in package.json. Rules:
 *
 *   - Bundled packages (code copied into dist/) should be in devDependencies
 *   - External packages (require() calls in dist/) should be in dependencies or
 *     peerDependencies
 *   - Packages used only for building should be in devDependencies This ensures
 *     consumers install only what they need.
 */

import { promises as fs } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getScriptLogger } from './process/script-output.mts'

import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

const rootPath = REPO_ROOT

// Node.js builtins to ignore (including node: prefix variants).
// node:smol-* are Keel SEA-bundled optional builtins, smol-util, smol-primordial;
// they appear in dist behind `mod.isBuiltin('node:smol-util')` guards and are only
// resolvable in SEA binaries, so they should never be expected in dependencies.
const KEEL_SEA_BUILTINS = ['node:smol-util', 'node:smol-primordial']
const BUILTIN_MODULES = new Set([
  ...builtinModules,
  ...builtinModules.map(m => `node:${m}`),
  ...KEEL_SEA_BUILTINS,
])

/**
 * Find all JavaScript files in dist directory.
 */
export async function findDistFiles(distPath: string): Promise<string[]> {
  const files: string[] = []

  try {
    const entries = await fs.readdir(distPath, { withFileTypes: true })

    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      const fullPath = path.join(distPath, entry.name)

      if (entry.isDirectory()) {
        files.push(...(await findDistFiles(fullPath)))
      } else if (
        entry.name.endsWith('.js') ||
        entry.name.endsWith('.mjs') ||
        entry.name.endsWith('.cjs')
      ) {
        files.push(fullPath)
      }
    }
  } catch {
    // Directory doesn't exist or can't be read
    return []
  }

  return files
}

// Substrings that only ever appear when the regex swept up a piece of source
// code instead of a module specifier.
const CODE_FRAGMENT_MARKERS = [
  '${',
  '"}',
  '`',
  '\n',
  ';',
  'function',
  'const ',
  'let ',
  'var ',
]

// Literal values a specifier-shaped match can be when the regex hit a JSON
// value or a keyword rather than a package.
const NON_PACKAGE_LITERALS = new Set(['false', 'null', 'true', 'undefined'])

// package.json field names, which the require/import regexes pick up out of
// embedded manifest text.
const MANIFEST_FIELD_NAMES = new Set([
  'dependencies',
  'description',
  'devDependencies',
  'name',
  'peerDependencies',
  'version',
])

// Quote and escape characters, which no module specifier carries.
const QUOTE_MARKERS = ['"', "'", '\\']

/**
 * True when a specifier-shaped match is really a piece of source code: empty,
 * a bare keyword, or carrying punctuation no specifier holds.
 */
export function looksLikeCodeFragment(specifier: string): boolean {
  return (
    specifier.length === 0 ||
    NON_PACKAGE_LITERALS.has(specifier) ||
    CODE_FRAGMENT_MARKERS.some(marker => specifier.includes(marker))
  )
}

/**
 * Check if a string is a valid package specifier.
 */
export function isValidPackageSpecifier(specifier: string): boolean {
  // Relative imports
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    return false
  }

  // Subpath imports (Node.js internal imports starting with #)
  if (specifier.startsWith('#')) {
    return false
  }

  if (looksLikeCodeFragment(specifier)) {
    return false
  }

  return !MANIFEST_FIELD_NAMES.has(specifier)
}

/**
 * Extract external package names from require() and import statements in built
 * files.
 */
export async function extractExternalPackages(
  filePath: string,
): Promise<Set<string>> {
  const content = await fs.readFile(filePath, 'utf8')
  const externals = new Set<string>()

  // Match require('package') or require("package")
  const requirePattern = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  // Match import from 'package' or import from "package"
  const importPattern = /(?:from|import)\s+['"]([^'"]+)['"]/g
  // Match dynamic import() calls
  const dynamicImportPattern = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g

  let match: RegExpExecArray | null

  // Extract from require()
  while ((match = requirePattern.exec(content)) !== null) {
    const specifier = match[1]
    if (!specifier) {
      continue
    }
    // Skip internal src/external/ wrapper paths, used by keel-lib pattern
    if (specifier.includes('/external/')) {
      continue
    }
    if (isValidPackageSpecifier(specifier)) {
      externals.add(specifier)
    }
  }

  // Extract from import statements
  while ((match = importPattern.exec(content)) !== null) {
    const specifier = match[1]
    if (!specifier) {
      continue
    }
    // Skip internal src/external/ wrapper paths, used by keel-lib pattern
    if (specifier.includes('/external/')) {
      continue
    }
    if (isValidPackageSpecifier(specifier)) {
      externals.add(specifier)
    }
  }

  // Extract from dynamic import()
  while ((match = dynamicImportPattern.exec(content)) !== null) {
    const specifier = match[1]
    if (!specifier) {
      continue
    }
    // Skip internal src/external/ wrapper paths, used by keel-lib pattern
    if (specifier.includes('/external/')) {
      continue
    }
    if (isValidPackageSpecifier(specifier)) {
      externals.add(specifier)
    }
  }

  return externals
}

// Punctuation a node_modules path fragment carries only when the regex ran
// into code rather than a real path segment.
const NON_PACKAGE_PUNCTUATION = [
  '"',
  "'",
  '`',
  '${',
  '\\',
  ';',
  '\n',
  'function',
  'const',
  'let',
  'var',
  '=',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
]

// Directory names that sit beside packages inside node_modules, or name a
// package manager rather than a dependency.
const NON_PACKAGE_DIR_NAMES = new Set([
  '.bin',
  'bin',
  'node',
  'npm',
  'pnpm',
  'yarn',
])

// npm's package-name length limit; anything longer came from a code match.
const MAX_PACKAGE_NAME_LENGTH = 214

/**
 * True when a node_modules path fragment cannot be a package name: it is
 * empty, longer than npm allows, names a sibling directory, or carries code
 * punctuation.
 */
export function isImplausiblePackageName(packageName: string): boolean {
  if (
    packageName.length === 0 ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH
  ) {
    return true
  }
  if (NON_PACKAGE_DIR_NAMES.has(packageName)) {
    return true
  }
  return NON_PACKAGE_PUNCTUATION.some(marker => packageName.includes(marker))
}

/**
 * Extract bundled package names from node_modules paths in comments and code.
 */
export async function extractBundledPackages(
  filePath: string,
): Promise<Set<string>> {
  const content = await fs.readFile(filePath, 'utf8')
  const bundled = new Set<string>()

  // Match node_modules paths in comments: node_modules/.pnpm/@scope+package@version/...
  // or node_modules/@scope/package/...
  // or node_modules/package/...
  const nodeModulesPattern =
    /node_modules\/(?:\.pnpm\/)?(@[^/]+\+[^@/]+|@[^/]+\/[^/]+|[^/@]+)/g

  let match: RegExpExecArray | null
  while ((match = nodeModulesPattern.exec(content)) !== null) {
    let packageName = match[1]
    if (!packageName) {
      continue
    }

    // Handle pnpm path format: @scope+package -> @scope/package
    if (packageName.includes('+')) {
      packageName = packageName.replace('+', '/')
    }

    if (isImplausiblePackageName(packageName)) {
      continue
    }

    bundled.add(packageName)
  }

  return bundled
}

/**
 * Get package name from a module specifier, strip subpaths.
 */
export function getPackageName(specifier: string): string | undefined {
  // Relative imports are not packages
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    return undefined
  }

  // Subpath imports (Node.js internal imports starting with #)
  if (specifier.startsWith('#')) {
    return undefined
  }

  if (looksLikeCodeFragment(specifier)) {
    return undefined
  }

  if (QUOTE_MARKERS.some(marker => specifier.includes(marker))) {
    return undefined
  }

  // Scoped package: @scope/package or @scope/package/subpath
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`
    }
    return undefined
  }

  // Regular package: package or package/subpath
  const parts = specifier.split('/')
  return parts[0] || undefined
}

interface PackageJson {
  name?: string | undefined
  version?: string | undefined
  main?: string | undefined
  types?: string | undefined
  dependencies?: Record<string, string> | undefined
  devDependencies?: Record<string, string> | undefined
  peerDependencies?: Record<string, string> | undefined
  optionalDependencies?: Record<string, string> | undefined
  exports?: Record<string, string | Record<string, string>> | undefined
}

/**
 * Read and parse package.json.
 */
export async function readPackageJson(): Promise<PackageJson> {
  const packageJsonPath = path.join(rootPath, 'package.json')
  const content = await fs.readFile(packageJsonPath, 'utf8')
  try {
    return JSON.parse(content)
  } catch (e) {
    throw new Error(
      `Failed to parse ${packageJsonPath}: ${e instanceof Error ? e.message : 'Unknown error'}`,
      { cause: e },
    )
  }
}

interface Violation {
  type: string
  package: string
  message: string
  fix: string
}

interface Warning {
  type: string
  package: string
  message: string
  fix: string
}

interface ValidationResult {
  violations: Violation[]
  warnings: Warning[]
}

/**
 * Every package the built output reaches for, split into the ones it requires
 * at runtime and the ones whose code was copied in. Builtins are dropped from
 * the external set: a consumer never installs them.
 */
export async function collectDistPackageUsage(
  distFiles: readonly string[],
): Promise<{ allBundled: Set<string>; allExternals: Set<string> }> {
  const allBundled = new Set<string>()
  const allExternals = new Set<string>()
  for (let i = 0, { length } = distFiles; i < length; i += 1) {
    const file = distFiles[i]!
    const externals = await extractExternalPackages(file)
    const bundled = await extractBundledPackages(file)

    // externals + bundled are Set<string> — use for...of, the
    // canonical fix for set / map / iterable iteration.
    for (const ext of externals) {
      const packageName = getPackageName(ext)
      if (packageName && !BUILTIN_MODULES.has(packageName)) {
        allExternals.add(packageName)
      }
    }

    for (const bun of bundled) {
      allBundled.add(bun)
    }
  }
  return { allBundled, allExternals }
}

/**
 * A violation per external package the consumer cannot install: it is left
 * external by the bundler but named in neither dependencies nor
 * peerDependencies.
 */
export function findUndeclaredExternals(config: {
  allExternals: ReadonlySet<string>
  dependencies: ReadonlySet<string>
  devDependencies: ReadonlySet<string>
  peerDependencies: ReadonlySet<string>
}): Violation[] {
  const { allExternals, dependencies, devDependencies, peerDependencies } = {
    __proto__: null,
    ...config,
  } as typeof config
  const violations: Violation[] = []
  for (const packageName of allExternals) {
    if (!dependencies.has(packageName) && !peerDependencies.has(packageName)) {
      violations.push({
        type: 'external-not-in-deps',
        package: packageName,
        message: `External package "${packageName}" is marked external but not in dependencies`,
        fix: devDependencies.has(packageName)
          ? `RECOMMENDED: Remove "${packageName}" from esbuild's "external" array to bundle it (keep in devDependencies)\n  OR: Move "${packageName}" to dependencies if it must stay external`
          : `RECOMMENDED: Remove "${packageName}" from esbuild's "external" array to bundle it\n  OR: Add "${packageName}" to dependencies if it must stay external`,
      })
    }
  }
  return violations
}

/**
 * A bundled package in `dependencies` is a violation — the consumer installs
 * a copy of code that already ships in dist/. One declared nowhere is a
 * warning, since the build still worked.
 */
export function findMisplacedBundledPackages(config: {
  allBundled: ReadonlySet<string>
  dependencies: ReadonlySet<string>
  devDependencies: ReadonlySet<string>
}): ValidationResult {
  const { allBundled, dependencies, devDependencies } = {
    __proto__: null,
    ...config,
  } as typeof config
  const violations: Violation[] = []
  const warnings: Warning[] = []
  for (const packageName of allBundled) {
    if (dependencies.has(packageName)) {
      violations.push({
        type: 'bundled-in-deps',
        package: packageName,
        message: `Bundled package "${packageName}" should be in devDependencies, not dependencies`,
        fix: `Move "${packageName}" from dependencies to devDependencies (code is bundled into dist/)`,
      })
    }

    if (!devDependencies.has(packageName) && !dependencies.has(packageName)) {
      warnings.push({
        type: 'bundled-not-declared',
        package: packageName,
        message: `Bundled package "${packageName}" is not declared in devDependencies`,
        fix: `Add "${packageName}" to devDependencies`,
      })
    }
  }
  return { violations, warnings }
}

/**
 * Validate bundle dependencies.
 */
export async function validateBundleDeps(): Promise<ValidationResult> {
  const distPath = path.join(rootPath, 'dist')
  const pkg = await readPackageJson()

  const dependencies = new Set(Object.keys(pkg.dependencies || {}))
  const devDependencies = new Set(Object.keys(pkg.devDependencies || {}))
  const peerDependencies = new Set(Object.keys(pkg.peerDependencies || {}))

  // Find all dist files
  const distFiles = await findDistFiles(distPath)

  if (distFiles.length === 0) {
    logger.info('No dist files found - run build first')
    return { violations: [], warnings: [] }
  }

  const { allBundled, allExternals } = await collectDistPackageUsage(distFiles)

  const bundledResult = findMisplacedBundledPackages({
    allBundled,
    dependencies,
    devDependencies,
  })

  return {
    violations: [
      ...findUndeclaredExternals({
        allExternals,
        dependencies,
        devDependencies,
        peerDependencies,
      }),
      ...bundledResult.violations,
    ],
    warnings: bundledResult.warnings,
  }
}

export async function main(): Promise<void> {
  try {
    const { violations, warnings } = await validateBundleDeps()

    if (violations.length === 0 && warnings.length === 0) {
      logger.success('Bundle dependencies validation passed')
      process.exitCode = 0
      return
    }

    if (violations.length > 0) {
      logger.fail('Bundle dependencies validation failed')
      logger.error('')

      for (let i = 0, { length } = violations; i < length; i += 1) {
        const violation = violations[i]!
        logger.error(`  ${violation.message}`)
        logger.error(`  ${violation.fix}`)
        logger.error('')
      }
    }

    if (warnings.length > 0) {
      logger.warn('Warnings:')
      logger.error('')

      for (let i = 0, { length } = warnings; i < length; i += 1) {
        const warning = warnings[i]!
        logger.log(`  ${warning.message}`)
        logger.log(`  ${warning.fix}`)
        logger.log('')
      }
    }

    // Only fail on violations, not warnings
    process.exitCode = violations.length > 0 ? 1 : 0
  } catch (e) {
    logger.error('Validation failed:', errorMessage(e))
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'validates that bundled vs external dependencies are correctly declared in package.json',
  help: 'Usage: node scripts/vowen/validate-bundle-deps.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
