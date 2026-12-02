import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ManifestConfig {
  CONDITIONAL_FILES: Array<{ files: string[] }>
  EXPECTED_FILES: string[]
  IDENTICAL_FILES: string[]
  OPTIONAL_IDENTICAL_FILES: string[]
  PRESET_FILES: string[]
  sourceRoots: Record<string, string>
}

interface ManagedImportsMockState {
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  manifest: ManifestConfig
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void> | unknown; meta: ScriptMeta }>
}

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-managed-imports-repo-'),
)

const MOCK_KEY = Symbol.for('vowen.test.managedFileImportsAreManaged')
const state: ManagedImportsMockState = {
  debugs: [],
  errors: [],
  isMain: true,
  manifest: {
    CONDITIONAL_FILES: [],
    EXPECTED_FILES: [],
    IDENTICAL_FILES: [],
    OPTIONAL_IDENTICAL_FILES: [],
    PRESET_FILES: [],
    sourceRoots: {},
  },
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/managed-file-imports-are-managed.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:managed-imports-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:managed-imports-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:managed-imports-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:managed-imports-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:managed-imports-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:managed-imports-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:managed-imports-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:managed-imports-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:managed-imports-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')].isMain
          }
        `,
      }
    }
    if (url === 'mock:managed-imports-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')]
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
  expandManagedEntries,
  extractRelativeSpecifiers,
  findUnmanagedImports,
  isManagedTarget,
  isScannableSource,
  main,
  readTemplateSource,
  resolveImportTarget,
} =
  await import('../../../../.vowen/scripts/check/managed-file-imports-are-managed.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('managed-file-imports-are-managed', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.manifest = {
      CONDITIONAL_FILES: [],
      EXPECTED_FILES: [],
      IDENTICAL_FILES: [],
      OPTIONAL_IDENTICAL_FILES: [],
      PRESET_FILES: [],
      sourceRoots: {},
    }
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('extracts deduplicated relative specifiers at statement and unquoted dynamic positions', () => {
    const source = [
      '/* block comment with import "./ignored-block.mts" */',
      '// line comment import "./ignored-line.mts"',
      "import fs from 'node:fs'",
      "import './side-effect.mts'",
      "import { helper } from './helper.mts'",
      "import { again } from './helper.mts'",
      'import {',
      '  multiLine,',
      "} from '../shared/utils.mts'",
      "export { reExport } from './re-export.mts'",
      'export const literal = 42',
      'const loaded = await import("./dynamic-loader.mts")',
      'const quoted = "import(\'./quoted-dynamic.mts\')"',
      'const interpolated = await import(`./template-${name}.mts`)',
    ].join('\r\n')

    assert.deepEqual(extractRelativeSpecifiers(source), [
      './side-effect.mts',
      './helper.mts',
      '../shared/utils.mts',
      './re-export.mts',
      './dynamic-loader.mts',
    ])
  })

  it('resolves relative import targets and enforces tree boundaries', () => {
    assert.equal(
      resolveImportTarget('scripts\\sub\\entry.mts', './sibling.mts'),
      'scripts/sub/sibling.mts',
    )
    assert.equal(
      resolveImportTarget('scripts/sub/entry.mts', '../shared/helper.mts'),
      'scripts/shared/helper.mts',
    )
    assert.equal(resolveImportTarget('scripts/entry.mts', '../..'), undefined)
    assert.equal(
      resolveImportTarget('scripts/entry.mts', '../../repo-owned.mts'),
      undefined,
    )
  })

  it('matches managed targets and scannable source extensions', () => {
    const managedSet = new Set([
      'src/exact.mts',
      'src/extensionless.ts',
      'src/folder/index.mjs',
    ])

    assert.equal(isManagedTarget('src/exact.mts', managedSet), true)
    assert.equal(isManagedTarget('src/extensionless', managedSet), true)
    assert.equal(isManagedTarget('src/folder', managedSet), true)
    assert.equal(isManagedTarget('src/missing', managedSet), false)

    assert.equal(isScannableSource('src\\module.mts'), true)
    assert.equal(isScannableSource('src/module.js'), true)
    assert.equal(isScannableSource('src/config.json'), false)
    assert.equal(isScannableSource('docs/guide.md'), false)
  })

  it('finds unmanaged imports while skipping non-source, missing-source, and out-of-tree imports', () => {
    const sources: Record<string, string | undefined> = {
      'a/entry.mts': [
        "import './managed.mts'",
        "import './missing-helper.mts'",
        "import '../../repo-only.mts'",
      ].join('\n'),
      'a/managed.mts': 'export const ok = true\n',
      'b/generated.mts': undefined,
      'c/data.json': '{"note": "import \'./not-code.mts\'"}',
    }

    const findings = findUnmanagedImports({
      managedPaths: [
        'c/data.json',
        'b/generated.mts',
        'a\\entry.mts',
        'a/managed.mts',
      ],
      readSource: relPosix => sources[relPosix],
    })

    assert.deepEqual(findings, [
      {
        importer: 'a/entry.mts',
        resolved: 'a/missing-helper.mts',
        specifier: './missing-helper.mts',
      },
    ])
  })

  it('expands managed file and directory entries while skipping .git and node_modules', t => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-expand-managed-'))
    const overrideDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-expand-override-'),
    )
    t.after(() => {
      rmSync(baseDir, { recursive: true, force: true })
      rmSync(overrideDir, { recursive: true, force: true })
    })

    writeFile(path.join(baseDir, 'single/file.mts'), 'export {}\n')
    writeFile(path.join(baseDir, 'pkg/sub/nested.mts'), 'export {}\n')
    writeFile(path.join(baseDir, 'pkg/.git/HEAD'), 'ref: refs/heads/main\n')
    writeFile(
      path.join(baseDir, 'pkg/node_modules/dep/index.js'),
      'module.exports = {}\n',
    )
    writeFile(path.join(overrideDir, 'custom/from-root.mts'), 'export {}\n')

    const expanded = expandManagedEntries(
      ['single\\file.mts', 'pkg', 'missing/entry.mts', 'custom/from-root.mts'],
      baseDir,
      {
        resolveBaseDir: entry =>
          entry === 'custom/from-root.mts' ? overrideDir : baseDir,
      },
    )

    assert.deepEqual(expanded, [
      'single/file.mts',
      'pkg',
      'pkg/sub/nested.mts',
      'custom/from-root.mts',
    ])
  })

  it('runs main() across vacuous, clean, --quiet, and failing scenarios and reads template sources', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    // 1. Vacuous pass before template/base/universal exists
    await state.runMainCalls[0]!.fn()
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugs.length, 0)
    assert.equal(readTemplateSource('missing/file.mts'), undefined)

    // 2. Populate fake manifest and template tree
    const templateBase = path.join(tempRepoRoot, 'template/base/universal')
    writeFile(
      path.join(tempRepoRoot, 'scripts/repo/commit-sync/manifest.mts'),
      `
        const cfg = () => globalThis[Symbol.for('vowen.test.managedFileImportsAreManaged')].manifest
        export const EXPECTED_FILES = new Proxy([], {
          get(target, prop) { return Reflect.get(cfg().EXPECTED_FILES, prop) },
          has(target, prop) { return Reflect.has(cfg().EXPECTED_FILES, prop) },
          ownKeys() { return Reflect.ownKeys(cfg().EXPECTED_FILES) },
          getOwnPropertyDescriptor(target, prop) { return Reflect.getOwnPropertyDescriptor(cfg().EXPECTED_FILES, prop) },
        })
        export const PRESET_FILES = new Proxy([], {
          get(target, prop) { return Reflect.get(cfg().PRESET_FILES, prop) },
          has(target, prop) { return Reflect.has(cfg().PRESET_FILES, prop) },
          ownKeys() { return Reflect.ownKeys(cfg().PRESET_FILES) },
          getOwnPropertyDescriptor(target, prop) { return Reflect.getOwnPropertyDescriptor(cfg().PRESET_FILES, prop) },
        })
        export const OPTIONAL_IDENTICAL_FILES = new Proxy([], {
          get(target, prop) { return Reflect.get(cfg().OPTIONAL_IDENTICAL_FILES, prop) },
          has(target, prop) { return Reflect.has(cfg().OPTIONAL_IDENTICAL_FILES, prop) },
          ownKeys() { return Reflect.ownKeys(cfg().OPTIONAL_IDENTICAL_FILES) },
          getOwnPropertyDescriptor(target, prop) { return Reflect.getOwnPropertyDescriptor(cfg().OPTIONAL_IDENTICAL_FILES, prop) },
        })
        export const CONDITIONAL_FILES = new Proxy([], {
          get(target, prop) { return Reflect.get(cfg().CONDITIONAL_FILES, prop) },
          has(target, prop) { return Reflect.has(cfg().CONDITIONAL_FILES, prop) },
          ownKeys() { return Reflect.ownKeys(cfg().CONDITIONAL_FILES) },
          getOwnPropertyDescriptor(target, prop) { return Reflect.getOwnPropertyDescriptor(cfg().CONDITIONAL_FILES, prop) },
        })
        export const IDENTICAL_FILES = new Proxy([], {
          get(target, prop) { return Reflect.get(cfg().IDENTICAL_FILES, prop) },
          has(target, prop) { return Reflect.has(cfg().IDENTICAL_FILES, prop) },
          ownKeys() { return Reflect.ownKeys(cfg().IDENTICAL_FILES) },
          getOwnPropertyDescriptor(target, prop) { return Reflect.getOwnPropertyDescriptor(cfg().IDENTICAL_FILES, prop) },
        })
        export function sourceRootFor(entry) {
          return cfg().sourceRoots[entry]
        }
      `,
    )

    writeFile(
      path.join(templateBase, 'lib/entry.mts'),
      "import './helper.mts'\n",
    )
    writeFile(path.join(templateBase, 'lib/helper.mts'), 'export {}\n')
    writeFile(
      path.join(tempRepoRoot, 'custom-root/extra.mts'),
      'export const extra = 1\n',
    )

    assert.equal(readTemplateSource('lib/helper.mts'), 'export {}\n')

    state.manifest = {
      CONDITIONAL_FILES: [{ files: ['custom-root/extra.mts'] }],
      EXPECTED_FILES: ['lib/entry.mts'],
      IDENTICAL_FILES: [],
      OPTIONAL_IDENTICAL_FILES: [],
      PRESET_FILES: ['lib/helper.mts'],
      sourceRoots: { 'custom-root/extra.mts': 'custom-root' },
    }

    // Clean non-quiet
    process.argv = ['node', 'managed-file-imports-are-managed.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'managed-file-imports-are-managed: OK (every relative import propagates).',
      ],
    ])
    assert.equal(state.errors.length, 0)

    // Clean --quiet
    state.debugs = []
    process.argv = ['node', 'managed-file-imports-are-managed.mts', '--quiet']
    await main()
    assert.equal(state.debugs.length, 0)

    // Failing run with unmanaged import
    writeFile(
      path.join(templateBase, 'lib/entry.mts'),
      "import './unmanaged-sibling.mts'\n",
    )
    process.argv = ['node', 'managed-file-imports-are-managed.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.match(
      state.errors[0]!,
      /managed-file-imports-are-managed: 1 relative import\(s\) the sync never delivers:/,
    )
    assert.match(state.errors[0]!, /lib\/entry\.mts/)
    assert.match(state.errors[0]!, /\.\/unmanaged-sibling\.mts/)
  })
})
