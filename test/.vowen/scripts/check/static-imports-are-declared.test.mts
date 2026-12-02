import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface StaticImportsMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  isMain: boolean
  packageJson: string
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setPaths?:
    | ((opts: { packageJson: string; repoRoot: string }) => void)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.staticImportsAreDeclared')
const state: StaticImportsMockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  isMain: true,
  packageJson: '',
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/static-imports-are-declared.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:static-imports-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:static-imports-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:static-imports-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:static-imports-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:static-imports-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:static-imports-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.staticImportsAreDeclared')]
          export let PACKAGE_JSON = s.packageJson
          export let REPO_ROOT = s.repoRoot
          s.setPaths = ({ packageJson, repoRoot }) => {
            PACKAGE_JSON = packageJson
            REPO_ROOT = repoRoot
          }
        `,
      }
    }
    if (url === 'mock:static-imports-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.staticImportsAreDeclared')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:static-imports-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.staticImportsAreDeclared')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:static-imports-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.staticImportsAreDeclared')].isMain
          }
        `,
      }
    }
    if (url === 'mock:static-imports-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.staticImportsAreDeclared')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  SCANNED_TREES,
  extractImportRefs,
  extractImportSpecifiers,
  findUndeclaredImports,
  findUndeclaredWorkspaceImports,
  governingManifestPath,
  isImportSatisfied,
  isTypeOnlyClause,
  listMtsFiles,
  main,
  packageNameFromSpecifier,
  readDeclaredPackageNames,
  readScannedFiles,
  typesPackageName,
} =
  await import('../../../../.vowen/scripts/check/static-imports-are-declared.mts')

const savedArgv = [...process.argv]

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-static-imports-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

afterEach(() => {
  state.debugCalls = []
  state.errors = []
  state.fails = []
  process.argv = [...savedArgv]
  process.exitCode = undefined
})

describe('static-imports-are-declared', () => {
  it('registers entrypoint with runMain when loaded as main module', t => {
    const repo = makeTempDir(t)
    writeFile(path.join(repo, 'package.json'), JSON.stringify({}))
    state.setPaths!({
      packageJson: path.join(repo, 'package.json'),
      repoRoot: repo,
    })
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    process.argv = ['node', 'static-imports-are-declared.mts']
    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
  })

  it('defines expected SCANNED_TREES', () => {
    assert.equal(SCANNED_TREES.length, 8)
    assert.equal(
      SCANNED_TREES.includes(path.join('.claude', 'hooks', 'vowen')),
      true,
    )
    assert.equal(SCANNED_TREES.includes(path.join('scripts', 'vowen')), true)
    assert.equal(
      SCANNED_TREES.includes(
        path.join('template', 'base', 'universal', '.claude', 'hooks', 'vowen'),
      ),
      true,
    )
  })

  it('listMtsFiles lists .mts files recursively and skips missing, hidden, node_modules, non-.mts, and broken symlinks', t => {
    const root = makeTempDir(t)
    assert.deepEqual(listMtsFiles(path.join(root, 'missing')), [])

    const topMts = path.join(root, 'a.mts')
    const nestedMts = path.join(root, 'sub', 'b.mts')
    writeFile(topMts, '')
    writeFile(nestedMts, '')
    writeFile(path.join(root, 'ignore.ts'), '')
    writeFile(path.join(root, '.hidden', 'secret.mts'), '')
    writeFile(path.join(root, 'node_modules', 'pkg', 'index.mts'), '')
    symlinkSync(
      path.join(root, 'does-not-exist.mts'),
      path.join(root, 'broken.mts'),
    )

    assert.deepEqual(
      listMtsFiles(root).toSorted(),
      [topMts, nestedMts].toSorted(),
    )
  })

  it('extractImportRefs and extractImportSpecifiers extract static value, type, re-export, and side-effect imports', () => {
    const source = [
      "import foo from 'pkg-a'",
      "import type { Bar } from 'mdast'",
      "import { type Baz, qux } from 'pkg-b/sub'",
      "import * as ns from '@scope/pkg-c'",
      "import 'side-effect-pkg'",
      "  export type { Qux } from '@scope/types-only/extra'",
      "export { one } from 'pkg-d'",
      "import type from 'default-named-type'",
      'const msg = \'export const x = []\\nlines from "fake-pkg"\'',
      "const dyn = await import('dynamic-pkg')",
      "const req = require('required-pkg')",
    ].join('\n')

    assert.deepEqual(extractImportRefs(source), [
      { specifier: 'pkg-a', typeOnly: false },
      { specifier: 'mdast', typeOnly: true },
      { specifier: 'pkg-b/sub', typeOnly: false },
      { specifier: '@scope/pkg-c', typeOnly: false },
      { specifier: '@scope/types-only/extra', typeOnly: true },
      { specifier: 'pkg-d', typeOnly: false },
      { specifier: 'default-named-type', typeOnly: false },
      { specifier: 'side-effect-pkg', typeOnly: false },
    ])

    assert.deepEqual(extractImportSpecifiers(source), [
      'pkg-a',
      'mdast',
      'pkg-b/sub',
      '@scope/pkg-c',
      '@scope/types-only/extra',
      'pkg-d',
      'default-named-type',
      'side-effect-pkg',
    ])
  })

  it('isTypeOnlyClause distinguishes leading type keyword from default binding named type', () => {
    assert.equal(isTypeOnlyClause(' type { Foo } '), true)
    assert.equal(isTypeOnlyClause(' type Foo '), true)
    assert.equal(isTypeOnlyClause(' type '), false)
    assert.equal(isTypeOnlyClause(' { type Foo } '), false)
    assert.equal(isTypeOnlyClause(' foo '), false)
  })

  it('typesPackageName formats scoped and unscoped DefinitelyTyped package names', () => {
    assert.equal(typesPackageName('mdast'), '@types/mdast')
    assert.equal(typesPackageName('@scope/name'), '@types/scope__name')
  })

  it('isImportSatisfied checks runtime packages and @types fallback for type-only imports only', () => {
    const declared = new Set(['real-pkg', '@types/mdast', '@types/scope__lib'])

    assert.equal(
      isImportSatisfied(
        { specifier: 'real-pkg', typeOnly: false },
        'real-pkg',
        declared,
      ),
      true,
    )
    assert.equal(
      isImportSatisfied(
        { specifier: 'mdast', typeOnly: true },
        'mdast',
        declared,
      ),
      true,
    )
    assert.equal(
      isImportSatisfied(
        { specifier: 'mdast', typeOnly: false },
        'mdast',
        declared,
      ),
      false,
    )
    assert.equal(
      isImportSatisfied(
        { specifier: '@scope/lib/sub', typeOnly: true },
        '@scope/lib',
        declared,
      ),
      true,
    )
    assert.equal(
      isImportSatisfied(
        { specifier: 'missing', typeOnly: true },
        'missing',
        declared,
      ),
      false,
    )
  })

  it('packageNameFromSpecifier resolves bare specifiers and ignores empty, relative, node:, and malformed scoped specifiers', () => {
    assert.equal(packageNameFromSpecifier(''), undefined)
    assert.equal(packageNameFromSpecifier('./local.mts'), undefined)
    assert.equal(packageNameFromSpecifier('../up.mts'), undefined)
    assert.equal(packageNameFromSpecifier('node:fs'), undefined)
    assert.equal(packageNameFromSpecifier('@onlyscope'), undefined)
    assert.equal(packageNameFromSpecifier('@scope/'), undefined)
    assert.equal(packageNameFromSpecifier('@scope/pkg'), '@scope/pkg')
    assert.equal(packageNameFromSpecifier('@scope/pkg/sub/path'), '@scope/pkg')
    assert.equal(packageNameFromSpecifier('typebox'), 'typebox')
    assert.equal(packageNameFromSpecifier('typebox/compile'), 'typebox')
  })

  it('readDeclaredPackageNames parses dependencies and devDependencies and returns empty set on missing or invalid JSON', t => {
    const dir = makeTempDir(t)
    assert.deepEqual(
      [...readDeclaredPackageNames(path.join(dir, 'missing.json'))],
      [],
    )

    const badJson = path.join(dir, 'bad.json')
    writeFile(badJson, '{bad json')
    assert.deepEqual([...readDeclaredPackageNames(badJson)], [])

    const emptyPkg = path.join(dir, 'empty.json')
    writeFile(emptyPkg, JSON.stringify({ name: 'empty' }))
    assert.deepEqual([...readDeclaredPackageNames(emptyPkg)], [])

    const fullPkg = path.join(dir, 'package.json')
    writeFile(
      fullPkg,
      JSON.stringify({
        dependencies: { alpha: '^1.0.0' },
        devDependencies: { '@types/mdast': '^4.0.0' },
      }),
    )
    assert.deepEqual([...readDeclaredPackageNames(fullPkg)].toSorted(), [
      '@types/mdast',
      'alpha',
    ])
  })

  it('findUndeclaredImports finds, deduplicates, and sorts undeclared imports while skipping satisfied and builtin ones', () => {
    const files = new Map<string, string>([
      [
        'z-file.mts',
        [
          "import fs from 'node:fs'",
          "import './local.mts'",
          "import { a } from 'declared-pkg'",
          "import type { Root } from 'mdast'",
          "import { x } from 'zeta-missing/one'",
          "import { y } from 'zeta-missing/two'",
          "import { m } from 'alpha-missing'",
        ].join('\n'),
      ],
      ['a-file.mts', "import 'beta-missing'"],
    ])
    const declared = new Set(['declared-pkg', '@types/mdast'])

    assert.deepEqual(findUndeclaredImports(files, declared), [
      {
        file: 'a-file.mts',
        packageName: 'beta-missing',
        specifier: 'beta-missing',
      },
      {
        file: 'z-file.mts',
        packageName: 'alpha-missing',
        specifier: 'alpha-missing',
      },
      {
        file: 'z-file.mts',
        packageName: 'zeta-missing',
        specifier: 'zeta-missing/one',
      },
    ])
  })

  it('governingManifestPath returns nearest package.json inside repoRoot or falls back to root manifest', t => {
    const repo = makeTempDir(t)
    const rootManifest = path.join(repo, 'package.json')
    const hookManifest = path.join(
      repo,
      '.claude',
      'hooks',
      'vowen',
      'package.json',
    )
    writeFile(rootManifest, '{}')
    writeFile(hookManifest, '{}')

    assert.equal(
      governingManifestPath(
        path.join(repo, '.claude', 'hooks', 'vowen', 'sub', 'hook.mts'),
        repo,
      ),
      hookManifest,
    )
    assert.equal(
      governingManifestPath(
        path.join(repo, 'scripts', 'vowen', 'run.mts'),
        repo,
      ),
      rootManifest,
    )
    assert.equal(
      governingManifestPath(path.join(repo, 'top.mts'), repo),
      rootManifest,
    )
    assert.equal(
      governingManifestPath(path.join(os.tmpdir(), 'outside.mts'), repo),
      rootManifest,
    )
  })

  it('findUndeclaredWorkspaceImports checks hook workspace manifests, caches reads, deduplicates by manifest+package, and sorts', t => {
    const repo = makeTempDir(t)
    writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        dependencies: { 'root-pkg': '1.0.0', 'ws-missing': '1.0.0' },
      }),
    )
    const hookA = path.join('.claude', 'hooks', 'vowen', 'a.mts')
    const hookB = path.join('.claude', 'hooks', 'vowen', 'b.mts')
    const hookC = path.join('.claude', 'hooks', 'repo', 'c.mts')
    const rootScript = path.join('scripts', 'vowen', 'd.mts')

    writeFile(
      path.join(repo, '.claude', 'hooks', 'vowen', 'package.json'),
      JSON.stringify({ dependencies: { 'ws-ok': '1.0.0' } }),
    )
    writeFile(
      path.join(repo, '.claude', 'hooks', 'repo', 'package.json'),
      JSON.stringify({ dependencies: {} }),
    )

    const files = new Map<string, string>([
      [rootScript, "import 'root-pkg'\nimport 'not-checked-here'"],
      [
        hookB,
        [
          "import 'node:path'",
          "import 'ws-ok'",
          "import 'ws-missing/a'",
          "import 'ws-alpha'",
        ].join('\n'),
      ],
      [hookA, "import 'ws-missing/b'"],
      [hookC, "import 'repo-missing'"],
    ])

    assert.deepEqual(findUndeclaredWorkspaceImports(files, repo), [
      {
        file: hookC,
        manifest: path.join('.claude', 'hooks', 'repo', 'package.json'),
        packageName: 'repo-missing',
        specifier: 'repo-missing',
      },
      {
        file: hookB,
        manifest: path.join('.claude', 'hooks', 'vowen', 'package.json'),
        packageName: 'ws-alpha',
        specifier: 'ws-alpha',
      },
      {
        file: hookB,
        manifest: path.join('.claude', 'hooks', 'vowen', 'package.json'),
        packageName: 'ws-missing',
        specifier: 'ws-missing/a',
      },
    ])
  })

  it('readScannedFiles reads .mts files relative to repoRoot and skips unreadable files', t => {
    const repo = makeTempDir(t)
    const readable = path.join(repo, 'scripts', 'vowen', 'ok.mts')
    const unreadable = path.join(repo, 'scripts', 'vowen', 'unreadable.mts')
    writeFile(readable, "import 'node:fs'\n")
    writeFile(unreadable, "import 'secret'\n")
    chmodSync(unreadable, 0o000)

    const files = readScannedFiles(repo, [
      path.join('scripts', 'vowen'),
      path.join('scripts', 'repo'),
    ])
    chmodSync(unreadable, 0o644)
    assert.deepEqual(
      [...files.entries()],
      [[path.join('scripts', 'vowen', 'ok.mts'), "import 'node:fs'\n"]],
    )
  })

  it('main reports root undeclared imports, workspace undeclared imports, and clean state (default and --quiet)', t => {
    const repo = makeTempDir(t)
    const rootPkgPath = path.join(repo, 'package.json')
    const scriptPath = path.join(repo, 'scripts', 'vowen', 'tool.mts')
    const hookDir = path.join(repo, '.claude', 'hooks', 'vowen')
    const hookPkgPath = path.join(hookDir, 'package.json')
    const hookScriptPath = path.join(hookDir, 'hook.mts')

    state.setPaths!({ packageJson: rootPkgPath, repoRoot: repo })

    // 1. Missing root declaration -> fails and sets exitCode = 1.
    writeFile(rootPkgPath, JSON.stringify({ dependencies: {} }))
    writeFile(scriptPath, "import 'missing-root-pkg'\n")
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      state.fails[0] ?? '',
      /a synced file imports a package the root package\.json does not declare/,
    )
    assert.equal(
      state.errors.some(line => line.includes('missing-root-pkg')),
      true,
    )

    // 2. Root declares it, hook workspace manifest omits it -> fails with workspace message.
    state.fails = []
    state.errors = []
    process.exitCode = undefined
    writeFile(
      rootPkgPath,
      JSON.stringify({
        dependencies: { 'missing-root-pkg': '1.0.0', 'hook-dep': '1.0.0' },
      }),
    )
    writeFile(hookPkgPath, JSON.stringify({ dependencies: {} }))
    writeFile(hookScriptPath, "import 'hook-dep'\n")
    main()
    assert.equal(process.exitCode, 1)
    assert.match(
      state.fails[0] ?? '',
      /a hook imports a package its OWN package\.json does not declare/,
    )
    assert.equal(
      state.errors.some(line => line.includes('hook-dep')),
      true,
    )

    // 3. Both manifests declare all imports, default mode -> logs debugNs.
    state.fails = []
    state.errors = []
    state.debugCalls = []
    process.exitCode = undefined
    writeFile(
      hookPkgPath,
      JSON.stringify({ dependencies: { 'hook-dep': 'catalog:' } }),
    )
    process.argv = ['node', 'static-imports-are-declared.mts']
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.ns, 'vowen:check')

    // 4. Clean with --quiet -> suppresses debugNs.
    state.debugCalls = []
    process.argv = ['node', 'static-imports-are-declared.mts', '--quiet']
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.debugCalls, [])
  })
})
