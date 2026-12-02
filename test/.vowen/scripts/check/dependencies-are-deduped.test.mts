import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface PathsMockState {
  setPnpmLock?: ((value: string | undefined) => void) | undefined
  setVowenCatalogYaml?: ((value: string | undefined) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.dependencies-are-deduped.test.mocks')
const mockState: PathsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_PATH = path.join(SCRIPTS_DIR, 'check/dependencies-are-deduped.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?dedup-paths-mock=1'

const PATHS_WRAPPER_SOURCE = `
import * as realPaths from ${JSON.stringify(PATHS_URL)}
const state = globalThis[Symbol.for('vowen.dependencies-are-deduped.test.mocks')]
export let PNPM_LOCK = realPaths.PNPM_LOCK
export let VOWEN_CATALOG_YAML = realPaths.VOWEN_CATALOG_YAML
state.setPnpmLock = value => {
  PNPM_LOCK = value ?? realPaths.PNPM_LOCK
}
state.setVowenCatalogYaml = value => {
  VOWEN_CATALOG_YAML = value ?? realPaths.VOWEN_CATALOG_YAML
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: PATHS_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectProductionClosure,
  isSemverVersion,
  main,
  majorOf,
  repoUsesRolldown,
  reportDuplicateMajors,
  reportUnredirectedDropIns,
  scan,
  scanLockfileGraph,
} =
  await import('../../../../.vowen/scripts/check/dependencies-are-deduped.mts')

function createTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dedup-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function captureStderr(): string[] {
  const chunks: string[] = []
  mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      )
      return true
    },
  )
  return chunks
}

afterEach(() => {
  mock.restoreAll()
  mockState.setPnpmLock?.(undefined)
  mockState.setVowenCatalogYaml?.(undefined)
  process.exitCode = undefined
})

describe('dependencies-are-deduped', () => {
  it('re-exports collectProductionClosure from pnpm-lockfile', () => {
    const closure = collectProductionClosure([
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      app:',
      '        specifier: ^1.0.0',
      '        version: 1.0.0',
      'snapshots:',
      '  app@1.0.0:',
      '    dependencies: {}',
    ])
    assert.deepEqual([...closure], ['app@1.0.0'])
  })

  describe('majorOf and isSemverVersion', () => {
    it('extracts major version with 0.x minor-as-major rule', () => {
      assert.equal(majorOf('7.8.1'), '7')
      assert.equal(majorOf('0.30.21'), '0.30')
      assert.equal(majorOf('0'), '0')
      assert.equal(majorOf('12'), '12')
    })

    it('detects semver-shaped registry versions vs URL/git resolutions', () => {
      assert.equal(isSemverVersion('1.0.0'), true)
      assert.equal(isSemverVersion('0.2.3'), true)
      assert.equal(isSemverVersion('https://example.com/pkg.tgz'), false)
      assert.equal(isSemverVersion('git+ssh://git@github.com/a/b.git'), false)
    })
  })

  describe('repoUsesRolldown', () => {
    it('returns false when no package.json or rolldown config exists', t => {
      const root = createTempDir(t)
      assert.equal(repoUsesRolldown(root), false)
    })

    it('detects rolldown in package.json dependencies or devDependencies', t => {
      const rootDeps = createTempDir(t)
      writeFileSync(
        path.join(rootDeps, 'package.json'),
        JSON.stringify({ dependencies: { rolldown: '^1.0.0' } }),
      )
      assert.equal(repoUsesRolldown(rootDeps), true)

      const rootDevDeps = createTempDir(t)
      writeFileSync(
        path.join(rootDevDeps, 'package.json'),
        JSON.stringify({ devDependencies: { rolldown: '^1.0.0' } }),
      )
      assert.equal(repoUsesRolldown(rootDevDeps), true)

      const rootOther = createTempDir(t)
      writeFileSync(
        path.join(rootOther, 'package.json'),
        JSON.stringify({ dependencies: { lodash: '^4.0.0' } }),
      )
      assert.equal(repoUsesRolldown(rootOther), false)

      const rootEmptyPkg = createTempDir(t)
      writeFileSync(path.join(rootEmptyPkg, 'package.json'), '')
      assert.equal(repoUsesRolldown(rootEmptyPkg), false)
    })

    it('detects rolldown config files at root and .config/{vowen,repo}', t => {
      const rootCfg = createTempDir(t)
      writeFileSync(path.join(rootCfg, 'rolldown.config.mts'), '')
      assert.equal(repoUsesRolldown(rootCfg), true)

      const vowenCfg = createTempDir(t)
      mkdirSync(path.join(vowenCfg, '.config', 'vowen'), { recursive: true })
      writeFileSync(
        path.join(vowenCfg, '.config', 'vowen', 'rolldown.config.js'),
        '',
      )
      assert.equal(repoUsesRolldown(vowenCfg), true)

      const repoCfg = createTempDir(t)
      mkdirSync(path.join(repoCfg, '.config', 'repo'), { recursive: true })
      writeFileSync(
        path.join(repoCfg, '.config', 'repo', 'rolldown.config.mjs'),
        '',
      )
      assert.equal(repoUsesRolldown(repoCfg), true)
    })
  })

  describe('scan and scanLockfileGraph', () => {
    it('finds cross-major duplicates, bundled duplicates, and unredirected drop-ins', () => {
      const lockfile = [
        "lockfileVersion: '9.0'",
        'overrides:',
        '  known-redirected: npm:@vowen-registry/known-redirected@1.0.0',
        'importers:',
        '  .:',
        '    dependencies:',
        '      app:',
        '        specifier: ^1.0.0',
        '        version: 1.0.0',
        '    devDependencies:',
        '      dev-only:',
        '        specifier: ^1.0.0',
        '        version: 1.0.0',
        'packages:',
        "  'app@1.0.0':",
        "  'bundled-dup@2.0.0':",
        "  'bundled-dup@10.0.0':",
        "  'dev-dup@0.1.0':",
        "  'dev-dup@0.2.0':",
        "  'same-minor@0.5.0':",
        "  'same-minor@0.5.1':",
        "  'git-only@1.0.0':",
        "  'git-only@https://example.com/pkg.tgz':",
        "  'bare-unscoped@1.0.0':",
        "  '@scope/bare-scoped@1.0.0':",
        "  '@vowen-registry/known-redirected@1.0.0':",
        'snapshots:',
        '  app@1.0.0:',
        '    dependencies:',
        '      bundled-dup: 2.0.0',
        '      same-minor: 0.5.0',
        '    optionalDependencies:',
        '      bundled-dup-opt: 1.0.0',
        '  bundled-dup@2.0.0:',
        '    dependencies:',
        '      bundled-dup: 10.0.0',
        '  bundled-dup@10.0.0:',
        '  dev-only@1.0.0:',
        '    dependencies:',
        '      dev-dup: 0.1.0',
        '  dev-dup@0.1.0:',
        '    dependencies:',
        '      dev-dup: 0.2.0',
        '  dev-dup@0.2.0:',
      ].join('\n')

      const catalog = [
        'catalog:',
        "  '@vowen-registry/bare-unscoped': ^1.0.0",
        "  '@vowen-registry/scope__bare-scoped': ^1.0.0",
        "  '@vowen-registry/unused-pkg': ^1.0.0",
      ].join('\n')

      const result = scan(lockfile, { vowenCatalogText: catalog })

      assert.deepEqual(result.duplicates, [
        { majors: ['2', '10'], name: 'bundled-dup' },
        { majors: ['0.1', '0.2'], name: 'dev-dup' },
      ])
      assert.deepEqual(result.bundledDuplicates, [
        { majors: ['2', '10'], name: 'bundled-dup' },
      ])
      assert.deepEqual(result.unredirected, [
        { dropIn: 'scope__bare-scoped', name: '@scope/bare-scoped' },
        { dropIn: 'bare-unscoped', name: 'bare-unscoped' },
      ])

      const clean = scan("lockfileVersion: '9.0'\npackages:\n  'ok@1.0.0':\n")
      assert.deepEqual(clean, {
        bundledDuplicates: [],
        duplicates: [],
        unredirected: [],
      })
    })

    it('handles scanLockfileGraph with empty options', () => {
      const result = scanLockfileGraph({
        catalogEntries: [],
        consumerEdges: new Map(),
        importerDeclarations: [],
        importerProductionRoots: new Set(),
        lines: [],
        lockfileVersion: '9.0',
        productionClosure: new Set(),
        text: '',
        versionsByName: new Map(),
      })
      assert.deepEqual(result, {
        bundledDuplicates: [],
        duplicates: [],
        unredirected: [],
      })
    })
  })

  describe('reportDuplicateMajors', () => {
    it('returns false without output when clean or non-enforced empty', () => {
      const stderr = captureStderr()
      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [],
          duplicates: [],
          enforce: false,
        }),
        false,
      )
      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [],
          duplicates: [],
          enforce: true,
        }),
        false,
      )
      assert.equal(stderr.length, 0)
    })

    it('prints informational notice when enforced repo has dev-only duplicates', () => {
      const stderr = captureStderr()
      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [],
          duplicates: [{ majors: ['1', '2'], name: 'a' }],
          enforce: true,
        }),
        false,
      )
      assert.match(stderr.join(''), /1 cross-major dup are dev\/test-only/)

      stderr.length = 0
      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [],
          duplicates: [
            { majors: ['1', '2'], name: 'a' },
            { majors: ['3', '4'], name: 'b' },
          ],
          enforce: true,
        }),
        false,
      )
      assert.match(stderr.join(''), /2 cross-major dups are dev\/test-only/)
    })

    it('reports singular and plural duplicates under non-enforced and enforced modes', () => {
      const stderr = captureStderr()

      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [],
          duplicates: [{ majors: ['1', '2'], name: 'foo' }],
          enforce: false,
        }),
        false,
      )
      assert.match(
        stderr.join(''),
        /1 package resolved at >1 major \(collapse candidates\)/,
      )
      assert.match(stderr.join(''), /foo: majors 1, 2/)

      stderr.length = 0
      assert.equal(
        reportDuplicateMajors({
          bundledDuplicates: [
            { majors: ['1', '2'], name: 'foo' },
            { majors: ['3', '4'], name: 'bar' },
          ],
          duplicates: [
            { majors: ['1', '2'], name: 'foo' },
            { majors: ['3', '4'], name: 'bar' },
          ],
          enforce: true,
        }),
        true,
      )
      assert.match(
        stderr.join(''),
        /2 packages resolved at >1 major \(MUST collapse — this repo bundles with rolldown\)/,
      )
      assert.match(stderr.join(''), /foo: majors 1, 2/)
      assert.match(stderr.join(''), /bar: majors 3, 4/)
    })
  })

  describe('reportUnredirectedDropIns', () => {
    it('returns false when empty and true with singular/plural messages otherwise', () => {
      const stderr = captureStderr()
      assert.equal(reportUnredirectedDropIns([]), false)
      assert.equal(stderr.length, 0)

      assert.equal(
        reportUnredirectedDropIns([{ dropIn: 'foo', name: 'foo' }]),
        true,
      )
      assert.match(
        stderr.join(''),
        /1 package with a @vowen-registry drop-in but no redirect/,
      )
      assert.match(stderr.join(''), /foo → @vowen-registry\/foo/)

      stderr.length = 0
      assert.equal(
        reportUnredirectedDropIns([
          { dropIn: 'foo', name: 'foo' },
          { dropIn: 's__bar', name: '@s/bar' },
        ]),
        true,
      )
      assert.match(
        stderr.join(''),
        /2 packages with a @vowen-registry drop-in but no redirect/,
      )
    })
  })

  describe('main', () => {
    it('exits 0 when lockfile is absent', t => {
      const root = createTempDir(t)
      mockState.setPnpmLock?.(path.join(root, 'pnpm-lock.yaml'))
      mockState.setVowenCatalogYaml?.(path.join(root, 'missing-catalog.yaml'))
      const stderr = captureStderr()

      main()
      assert.equal(process.exitCode, 0)
      assert.equal(stderr.length, 0)
    })

    it('exits 1 when lockfile is unrecognized', t => {
      const root = createTempDir(t)
      const lockPath = path.join(root, 'pnpm-lock.yaml')
      writeFileSync(lockPath, 'invalid content without lockfileVersion\n')
      mockState.setPnpmLock?.(lockPath)
      const stderr = captureStderr()

      main()
      assert.equal(process.exitCode, 1)
      assert.match(stderr.join(''), /cannot read the lockfile/)
      assert.match(stderr.join(''), /unrecognized/)
    })

    it('exits 0 on clean lockfile without catalog and on non-rolldown duplicates', t => {
      const root = createTempDir(t)
      const lockPath = path.join(root, 'pnpm-lock.yaml')
      const catalogPath = path.join(root, 'pnpm-workspace.vowen.yaml')
      writeFileSync(
        lockPath,
        [
          "lockfileVersion: '9.0'",
          'packages:',
          "  'dup@1.0.0':",
          "  'dup@2.0.0':",
        ].join('\n'),
      )
      mockState.setPnpmLock?.(lockPath)
      mockState.setVowenCatalogYaml?.(catalogPath)
      const stderr = captureStderr()

      main()
      assert.equal(process.exitCode, 0)
      assert.match(stderr.join(''), /collapse candidates/)
    })

    it('exits 1 when rolldown repo has bundled duplicates or when drop-in is unredirected', t => {
      const root = createTempDir(t)
      const lockPath = path.join(root, 'pnpm-lock.yaml')
      const catalogPath = path.join(root, 'pnpm-workspace.vowen.yaml')
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ dependencies: { rolldown: '^1.0.0' } }),
      )
      writeFileSync(
        lockPath,
        [
          "lockfileVersion: '9.0'",
          'importers:',
          '  .:',
          '    dependencies:',
          '      app:',
          '        specifier: ^1.0.0',
          '        version: 1.0.0',
          'packages:',
          "  'app@1.0.0':",
          "  'dup@1.0.0':",
          "  'dup@2.0.0':",
          'snapshots:',
          '  app@1.0.0:',
          '    dependencies:',
          '      dup: 1.0.0',
          '  dup@1.0.0:',
          '    dependencies:',
          '      dup: 2.0.0',
          '  dup@2.0.0:',
        ].join('\n'),
      )
      writeFileSync(
        catalogPath,
        'catalog:\n  "@vowen-registry/clean": ^1.0.0\n',
      )
      mockState.setPnpmLock?.(lockPath)
      mockState.setVowenCatalogYaml?.(catalogPath)
      const stderr = captureStderr()

      main()
      assert.equal(process.exitCode, 1)
      assert.match(stderr.join(''), /MUST collapse/)

      // Non-rolldown repo with unredirected drop-in from catalog also fails
      rmSync(path.join(root, 'package.json'))
      writeFileSync(
        lockPath,
        ["lockfileVersion: '9.0'", 'packages:', "  'clean@1.0.0':"].join('\n'),
      )
      stderr.length = 0
      process.exitCode = undefined

      main()
      assert.equal(process.exitCode, 1)
      assert.match(stderr.join(''), /clean → @vowen-registry\/clean/)

      // Clean lockfile with no duplicates and no unredirected drop-ins -> exit 0
      writeFileSync(catalogPath, 'catalog: {}\n')
      stderr.length = 0
      process.exitCode = undefined

      main()
      assert.equal(process.exitCode, 0)
      assert.equal(stderr.length, 0)
    })
  })

  it('executes the CLI entrypoint under isMainModule with mocked paths', t => {
    const root = createTempDir(t)
    const preloadPath = path.join(root, 'preload.mjs')
    const lockPath = path.join(root, 'pnpm-lock.yaml')
    const catalogPath = path.join(root, 'pnpm-workspace.vowen.yaml')
    writeFileSync(
      preloadPath,
      [
        `import { registerHooks } from 'node:module'`,
        `const targetUrl = ${JSON.stringify(TARGET_URL)}`,
        `const pathsUrl = ${JSON.stringify(PATHS_URL)}`,
        `const pathsWrapper = "export const PNPM_LOCK = " + ${JSON.stringify(JSON.stringify(lockPath))} + "; export const VOWEN_CATALOG_YAML = " + ${JSON.stringify(JSON.stringify(catalogPath))}`,
        `registerHooks({`,
        `  resolve(specifier, context, nextResolve) {`,
        `    if (context.parentURL === targetUrl) {`,
        `      const resolved = nextResolve(specifier, context)`,
        `      if (resolved.url === pathsUrl) return { ...resolved, url: resolved.url + '?cli-mock=1' }`,
        `      return resolved`,
        `    }`,
        `    return nextResolve(specifier, context)`,
        `  },`,
        `  load(url, context, nextLoad) {`,
        `    if (url === pathsUrl + '?cli-mock=1') return { format: 'module', shortCircuit: true, source: pathsWrapper }`,
        `    return nextLoad(url, context)`,
        `  },`,
        `})`,
      ].join('\n'),
    )

    const res = spawnSync(
      process.execPath,
      ['--import', preloadPath, TARGET_PATH],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
  })
})
