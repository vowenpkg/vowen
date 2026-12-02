import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.publicFilesAreExported')
const state: MockState = {
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/public-files-are-exported.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pfae-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pfae-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pfae-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pfae-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:pfae-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publicFilesAreExported')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:pfae-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publicFilesAreExported')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              log: msg => s.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:pfae-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.publicFilesAreExported')].isMain
          }
        `,
      }
    }
    if (url === 'mock:pfae-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publicFilesAreExported')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  binTargetsOf,
  checkPackageExports,
  collectExportTargets,
  collectPublicFiles,
  createExportsScanContext,
  exportPatternRegex,
  findOrphanedPublicFiles,
  findStaleExportTargets,
  findUntypedExports,
  ignoreGlobsOf,
  runCheck,
} =
  await import('../../../../.vowen/scripts/check/public-files-are-exported.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfae-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('public-files-are-exported', () => {
  afterEach(() => {
    state.fails = []
    state.logs = []
  })

  it('collectExportTargets extracts string leaves recursively', () => {
    const out = collectExportTargets({
      '.': {
        types: './dist/index.d.mts',
        import: ['./dist/index.mjs', { default: './dist/fallback.js' }],
        unused: null,
        flag: false,
      },
      './extra': './dist/extra.cjs',
    })
    assert.deepEqual([...out].toSorted(), [
      './dist/extra.cjs',
      './dist/fallback.js',
      './dist/index.d.mts',
      './dist/index.mjs',
    ])
    assert.equal(collectExportTargets(undefined).size, 0)
    assert.equal(collectExportTargets(42).size, 0)
  })

  it('exportPatternRegex converts subpath patterns with metachar escaping', () => {
    const re = exportPatternRegex('./dist/*.d.ts')
    assert.equal(re.test('dist/a/b.d.ts'), true)
    assert.equal(re.test('dist/a/b.d.mts'), false)

    const literalDot = exportPatternRegex('./pkg+1/v1.0/*.mjs')
    assert.equal(literalDot.test('pkg+1/v1.0/mod.mjs'), true)
    assert.equal(literalDot.test('pkg+1/v1x0/mod.mjs'), false)
  })

  it('collectPublicFiles filters by output dirs, extensions, privacy, and junk', t => {
    const emptyPkg = makeTempDir(t)
    assert.deepEqual(collectPublicFiles(emptyPkg), [])

    const pkgDir = makeTempDir(t)
    writeFile(path.join(pkgDir, 'dist/index.js'))
    writeFile(path.join(pkgDir, 'dist/index.d.ts'))
    writeFile(path.join(pkgDir, 'dist/index.js.map'))
    writeFile(path.join(pkgDir, 'dist/sub/mod.mjs'))
    writeFile(path.join(pkgDir, 'dist/sub/mod.d.mts'))
    writeFile(path.join(pkgDir, 'build/legacy.cjs'))
    writeFile(path.join(pkgDir, 'build/legacy.d.cts'))
    // Private and junk paths that must be excluded
    writeFile(path.join(pkgDir, 'dist/_helper.js'))
    writeFile(path.join(pkgDir, 'dist/_internal/secret.mjs'))
    writeFile(path.join(pkgDir, 'dist/external/vendor.js'))
    writeFile(path.join(pkgDir, 'dist/internal/hidden.js'))
    writeFile(path.join(pkgDir, 'dist/coverage/cov.js'))
    writeFile(path.join(pkgDir, 'dist/node_modules/dep/index.js'))
    writeFile(path.join(pkgDir, 'dist/scripts/gen.mjs'))
    writeFile(path.join(pkgDir, 'dist/src/orig.js'))
    writeFile(path.join(pkgDir, 'dist/test/spec.js'))
    writeFile(path.join(pkgDir, 'dist/tests/spec.js'))
    writeFile(path.join(pkgDir, 'dist/tools/cli.js'))
    writeFile(path.join(pkgDir, 'dist/vendor/lib.js'))
    // Broken symlink exercises statSync catch in walkDir
    symlinkSync('nonexistent', path.join(pkgDir, 'dist/broken.js'))

    const files = collectPublicFiles(pkgDir, ['internal']).toSorted()
    assert.deepEqual(files, [
      'build/legacy.cjs',
      'build/legacy.d.cts',
      'dist/index.d.ts',
      'dist/index.js',
      'dist/sub/mod.d.mts',
      'dist/sub/mod.mjs',
    ])

    // Output root as a regular file exercises readdirSync catch in walkDir
    const fileRootPkg = makeTempDir(t)
    writeFile(path.join(fileRootPkg, 'dist'), 'not a dir')
    assert.deepEqual(collectPublicFiles(fileRootPkg), [])
  })

  it('createExportsScanContext handles unbuilt outputs, caching, dot/node_modules skips, and errors', t => {
    const unbuiltPkg = makeTempDir(t)
    writeFile(path.join(unbuiltPkg, 'src/index.ts'))
    const unbuiltCtx = createExportsScanContext(unbuiltPkg)
    assert.equal(unbuiltCtx.pointsAtUnbuiltOutput('dist/index.js'), true)
    assert.equal(unbuiltCtx.pointsAtUnbuiltOutput('./build/index.js'), true)
    assert.equal(unbuiltCtx.pointsAtUnbuiltOutput('src/index.ts'), false)

    const builtPkg = makeTempDir(t)
    writeFile(path.join(builtPkg, 'dist/a.js'))
    writeFile(path.join(builtPkg, 'dist/a.d.ts'))
    writeFile(path.join(builtPkg, '.hidden/secret.js'))
    writeFile(path.join(builtPkg, 'node_modules/pkg/index.js'))
    symlinkSync('missing', path.join(builtPkg, 'dist/dangling.js'))

    const builtCtx = createExportsScanContext(builtPkg)
    assert.equal(builtCtx.pointsAtUnbuiltOutput('dist/a.js'), false)
    assert.deepEqual(builtCtx.filesMatching('./dist/*.js'), ['dist/a.js'])
    // Second call uses cached packageFiles
    assert.deepEqual(builtCtx.filesMatching('./dist/*.d.ts'), ['dist/a.d.ts'])

    // Missing pkgDir exercises readdirSync catch in listPackageFiles
    const missingCtx = createExportsScanContext(
      path.join(builtPkg, 'does-not-exist'),
    )
    assert.deepEqual(missingCtx.filesMatching('*.js'), [])
  })

  it('findStaleExportTargets validates literal and pattern targets', t => {
    const pkgDir = makeTempDir(t)
    writeFile(path.join(pkgDir, 'dist/ok.js'))
    writeFile(path.join(pkgDir, 'dist/sub/one.mjs'))
    const context = createExportsScanContext(pkgDir)

    const scan = findStaleExportTargets({
      context,
      ignoreGlobs: ['dist/ignored-missing.js', 'dist/ignored-*/*.js'],
      pkgDir,
      pkgName: 'pkg-a',
      targets: new Set([
        './dist/ok.js',
        './dist/missing.js',
        './dist/ignored-missing.js',
        './build/unbuilt.js',
        './dist/sub/*.mjs',
        './dist/empty/*.mjs',
        './dist/ignored-*/*.js',
        './build/unbuilt-*.mjs',
      ]),
    })

    assert.equal(scan.exportedFiles.has('dist/ok.js'), true)
    assert.equal(scan.exportedFiles.has('dist/sub/one.mjs'), true)
    assert.equal(scan.findings.length, 2)
    assert.equal(scan.findings[0]!.kind, 'stale_export')
    assert.match(scan.findings[0]!.detail, /does not exist/)
    assert.equal(scan.findings[1]!.kind, 'stale_export')
    assert.match(scan.findings[1]!.detail, /matches no file on disk/)
  })

  it('findOrphanedPublicFiles flags uncovered public files and respects bin/ignore/exports', t => {
    const pkgDir = makeTempDir(t)
    writeFile(path.join(pkgDir, 'dist/exported.js'))
    writeFile(path.join(pkgDir, 'dist/cli.js'))
    writeFile(path.join(pkgDir, 'dist/ignored.js'))
    writeFile(path.join(pkgDir, 'dist/orphan.js'))

    const findings = findOrphanedPublicFiles({
      binTargets: ['./dist/cli.js'],
      exportedFiles: new Set(['dist/exported.js']),
      ignoreGlobs: ['dist/ignored.js'],
      pkgDir,
      pkgName: 'pkg-b',
    })

    assert.equal(findings.length, 1)
    assert.equal(findings[0]!.kind, 'orphaned_public_file')
    assert.match(findings[0]!.detail, /dist\/orphan\.js/)
  })

  it('findUntypedExports checks condition shape and types target existence', t => {
    const pkgDir = makeTempDir(t)
    writeFile(path.join(pkgDir, 'dist/index.js'))
    writeFile(path.join(pkgDir, 'dist/index.d.ts'))
    writeFile(path.join(pkgDir, 'dist/sub/a.d.mts'))
    const context = createExportsScanContext(pkgDir)

    const findings = findUntypedExports({
      context,
      exportsValue: {
        '.': {
          types: './dist/index.d.ts',
          default: './dist/index.js',
        },
        './bare': './dist/index.js',
        './missing-types': {
          types: './dist/missing.d.ts',
          default: './dist/index.js',
        },
        './pattern-ok/*': {
          types: './dist/sub/*.d.mts',
          default: './dist/index.js',
        },
        './pattern-missing/*': {
          types: './dist/none/*.d.mts',
          default: './dist/index.js',
        },
        './unbuilt': {
          types: './build/unbuilt.d.ts',
          default: './build/unbuilt.js',
        },
      },
      pkgDir,
      pkgName: 'pkg-c',
    })

    assert.equal(findings.length, 3)
    assert.ok(findings.every(f => f.kind === 'untyped_export'))
    assert.match(findings[0]!.detail, /exports\["\.\/bare"\]/)
    assert.match(findings[1]!.detail, /does not exist on disk/)
    assert.match(findings[2]!.detail, /matches no declaration file on disk/)
  })

  it('checkPackageExports combines all three passes with default and custom options', t => {
    const cleanDir = makeTempDir(t)
    writeFile(path.join(cleanDir, 'dist/index.js'))
    writeFile(path.join(cleanDir, 'dist/index.d.ts'))
    assert.deepEqual(
      checkPackageExports('clean-pkg', cleanDir, {
        '.': {
          types: './dist/index.d.ts',
          default: './dist/index.js',
        },
      }),
      [],
    )

    const dirtyDir = makeTempDir(t)
    writeFile(path.join(dirtyDir, 'dist/index.js'))
    writeFile(path.join(dirtyDir, 'dist/orphan.js'))
    writeFile(path.join(dirtyDir, 'dist/secret/a.js'))
    const findings = checkPackageExports(
      'dirty-pkg',
      dirtyDir,
      {
        '.': {
          types: './dist/missing.d.ts',
          default: './dist/index.js',
        },
        './stale': './dist/nope.d.ts',
      },
      {
        ignoreGlobs: ['dist/missing.d.ts'],
        privateSegments: ['secret'],
      },
    )
    // ignoreGlobs does NOT excuse types targets in pass 3
    assert.deepEqual(findings.map(f => f.kind).toSorted(), [
      'orphaned_public_file',
      'stale_export',
      'untyped_export',
    ])
  })

  it('binTargetsOf handles string, object, and absent/invalid bin values', () => {
    assert.deepEqual(binTargetsOf({ bin: './dist/cli.js' }), ['./dist/cli.js'])
    assert.deepEqual(
      binTargetsOf({ bin: { a: './dist/a.js', b: './dist/b.js' } }),
      ['./dist/a.js', './dist/b.js'],
    )
    assert.deepEqual(binTargetsOf({}), [])
    assert.deepEqual(binTargetsOf({ bin: null }), [])
  })

  it('ignoreGlobsOf reads config ignore globs and fails soft on missing/empty/broken configs', async t => {
    const noConfigDir = makeTempDir(t)
    assert.deepEqual(await ignoreGlobsOf(noConfigDir), [])

    const withIgnoreDir = makeTempDir(t)
    writeFile(
      path.join(withIgnoreDir, 'scripts/repo/package-exports.config.mts'),
      'export const config = { ignore: ["dist/bin.js"] }\n',
    )
    assert.deepEqual(await ignoreGlobsOf(withIgnoreDir), ['dist/bin.js'])

    const emptyConfigDir = makeTempDir(t)
    writeFile(
      path.join(emptyConfigDir, 'scripts/repo/package-exports.config.mts'),
      'export const config = {}\n',
    )
    assert.deepEqual(await ignoreGlobsOf(emptyConfigDir), [])

    const brokenConfigDir = makeTempDir(t)
    writeFile(
      path.join(brokenConfigDir, 'scripts/repo/package-exports.config.mts'),
      'throw new Error("boom")\n',
    )
    assert.deepEqual(await ignoreGlobsOf(brokenConfigDir), [])
  })

  it('runCheck skips non-applicable packages, reports clean/failing runs, and wires entrypoint', async t => {
    const cleanRepo = makeTempDir(t)
    writeFile(
      path.join(cleanRepo, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    // Root package: private -> skipped
    writeFile(
      path.join(cleanRepo, 'package.json'),
      JSON.stringify({ name: 'root', private: true }),
    )
    // No exports -> skipped
    writeFile(
      path.join(cleanRepo, 'packages/no-exports/package.json'),
      JSON.stringify({ name: 'no-exports' }),
    )
    // OS-gated -> skipped
    writeFile(
      path.join(cleanRepo, 'packages/os-pkg/package.json'),
      JSON.stringify({ name: 'os-pkg', os: ['linux'], exports: './x.js' }),
    )
    // CPU-gated -> skipped
    writeFile(
      path.join(cleanRepo, 'packages/cpu-pkg/package.json'),
      JSON.stringify({ name: 'cpu-pkg', cpu: ['arm64'], exports: './x.js' }),
    )
    // Malformed package.json -> skipped
    writeFile(
      path.join(cleanRepo, 'packages/bad-json/package.json'),
      '{invalid',
    )
    // Valid package with ignore config and bin
    writeFile(
      path.join(cleanRepo, 'packages/good/package.json'),
      JSON.stringify({
        name: 'good',
        bin: './dist/cli.js',
        exports: {
          '.': { types: './dist/index.d.ts', default: './dist/index.js' },
        },
      }),
    )
    writeFile(path.join(cleanRepo, 'packages/good/dist/index.js'))
    writeFile(path.join(cleanRepo, 'packages/good/dist/index.d.ts'))
    writeFile(path.join(cleanRepo, 'packages/good/dist/cli.js'))
    writeFile(path.join(cleanRepo, 'packages/good/dist/ignored.js'))
    writeFile(
      path.join(
        cleanRepo,
        'packages/good/scripts/repo/package-exports.config.mts',
      ),
      'export const config = { ignore: ["dist/ignored.js"] }\n',
    )

    assert.equal(await runCheck(cleanRepo), 0)
    assert.equal(state.fails.length, 0)
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0]!, /every exports target resolves/)

    // Failing repo with nameless package (falls back to basename)
    state.logs = []
    state.fails = []
    const badRepo = makeTempDir(t)
    writeFile(
      path.join(badRepo, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    writeFile(
      path.join(badRepo, 'package.json'),
      JSON.stringify({ name: 'root', private: true }),
    )
    writeFile(
      path.join(badRepo, 'packages/anon/package.json'),
      JSON.stringify({ exports: { '.': './dist/missing.js' } }),
    )
    writeFile(path.join(badRepo, 'packages/anon/dist/orphan.js'))

    assert.equal(await runCheck(badRepo), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /finding\(s\):/)
    assert.ok(state.logs.some(line => line.includes('anon [')))

    // Entrypoint wiring captured at import time
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    state.logs = []
    state.fails = []
    state.setRepoRoot!(cleanRepo)
    assert.equal(await state.runMainCalls[0]!.fn(), 0)
  })
})
