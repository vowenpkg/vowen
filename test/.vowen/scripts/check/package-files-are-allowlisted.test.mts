import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnSyncResult {
  status: number | null
  stdout: Buffer | string | null
  stderr?: Buffer | string | null | undefined
}

interface PackageFilesMockState {
  logs: {
    error: string[]
    fail: string[]
    info: string[]
    log: string[]
    warn: string[]
  }
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  spawnSync?:
    | ((
        command: string,
        args: readonly string[],
        options: { cwd?: string | undefined },
      ) => SpawnSyncResult)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.package-files-are-allowlisted.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/package-files-are-allowlisted.mts'),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-init-'))
writeFileSync(
  path.join(initialRepo, 'package.json'),
  JSON.stringify({ name: 'init-root', private: true }),
)

const mockState: PackageFilesMockState = {
  logs: {
    error: [],
    fail: [],
    info: [],
    log: [],
    warn: [],
  },
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pfaa-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-files-are-allowlisted.test.mocks')]
          export function spawnSync(command, args = [], options = {}) {
            if (state.spawnSync) {
              return state.spawnSync(command, args, options)
            }
            return { status: 1, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:pfaa-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-files-are-allowlisted.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:pfaa-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pfaa-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-files-are-allowlisted.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:pfaa-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.package-files-are-allowlisted.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.logs.error.push(msg),
              fail: msg => state.logs.fail.push(msg),
              info: msg => state.logs.info.push(msg),
              log: msg => state.logs.log.push(msg),
              warn: msg => state.logs.warn.push(msg),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:pfaa-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pfaa-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pfaa-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pfaa-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pfaa-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ESSENTIAL_FILES,
  FORBIDDEN_PUBLISHED_PATTERNS,
  checkPackage,
  computeCanonicalFiles,
  expandWorkspaceGlob,
  findWorkspacePackages,
  matchesAny,
  packWithNpm,
  packWithPnpm,
  parseWorkspaceGlobs,
  readPackageJson,
  rewriteFilesAllowlist,
  runCheck,
  runPackDryRun,
  shouldSkip,
} =
  await import('../../../../.vowen/scripts/check/package-files-are-allowlisted.mts')

const originalArgv = [...process.argv]
const originalDebug = process.env['SOCKET_DEBUG']

function clearLogs(): void {
  mockState.logs.error.length = 0
  mockState.logs.fail.length = 0
  mockState.logs.info.length = 0
  mockState.logs.log.length = 0
  mockState.logs.warn.length = 0
}

afterEach(() => {
  mockState.spawnSync = undefined
  clearLogs()
  process.argv = [...originalArgv]
  if (originalDebug === undefined) {
    delete process.env['SOCKET_DEBUG']
  } else {
    process.env['SOCKET_DEBUG'] = originalDebug
  }
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('package-files-are-allowlisted', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    process.argv = ['node', 'script.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
  })

  it('exposes forbidden and essential file patterns', () => {
    assert.ok(FORBIDDEN_PUBLISHED_PATTERNS.length > 0)
    assert.ok(ESSENTIAL_FILES.length === 2)
  })

  it('parseWorkspaceGlobs handles absent key, empty list, quotes, comments, and breaks', () => {
    assert.equal(parseWorkspaceGlobs('catalog:\n  foo: 1.0.0\n'), undefined)
    assert.deepEqual(parseWorkspaceGlobs('packages:\n\n  - ignored\n'), [])
    assert.deepEqual(
      parseWorkspaceGlobs(
        [
          'packages:',
          "  - 'packages/*' # core",
          '  - "apps/*"',
          '  - tools/cli',
          '  # comment only',
          'catalog:',
          '  - not-a-package',
        ].join('\r\n'),
      ),
      ['packages/*', 'apps/*', 'tools/cli'],
    )
  })

  it('expandWorkspaceGlob and findWorkspacePackages resolve workspace roots', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-ws-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    // Without pnpm-workspace.yaml -> root only.
    assert.deepEqual(findWorkspacePackages(root), [root])

    // With pnpm-workspace.yaml lacking packages: -> root only.
    writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'catalog: {}\n')
    assert.deepEqual(findWorkspacePackages(root), [root])

    // Negation and missing dirs.
    assert.deepEqual(expandWorkspaceGlob(root, '!packages/skip'), [])
    assert.deepEqual(expandWorkspaceGlob(root, 'missing-dir'), [])
    assert.deepEqual(expandWorkspaceGlob(root, 'missing-dir/*'), [])

    // Direct dir with package.json + wildcard dir with mixed children.
    mkdirSync(path.join(root, 'single'), { recursive: true })
    writeFileSync(path.join(root, 'single/package.json'), '{"name":"single"}')

    mkdirSync(path.join(root, 'packages/pkg-a'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/pkg-a/package.json'),
      '{"name":"pkg-a"}',
    )
    mkdirSync(path.join(root, 'packages/no-pkg'), { recursive: true })
    writeFileSync(path.join(root, 'packages/README.md'), 'file child')

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'packages:',
        '  - "!packages/ignored"',
        '  - "single"',
        '  - "packages/*"',
        '  - "absent/*"',
      ].join('\n'),
    )

    assert.deepEqual(findWorkspacePackages(root), [
      root,
      path.join(root, 'single'),
      path.join(root, 'packages/pkg-a'),
    ])
  })

  it('readPackageJson returns undefined on missing or malformed JSON and object on valid JSON', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-pkgjson-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readPackageJson(dir), undefined)

    writeFileSync(path.join(dir, 'package.json'), '{bad json')
    assert.equal(readPackageJson(dir), undefined)

    writeFileSync(
      path.join(dir, 'package.json'),
      '{"name":"demo","files":["dist"]}',
    )
    assert.deepEqual(readPackageJson(dir), { name: 'demo', files: ['dist'] })
  })

  it('packWithPnpm, packWithNpm, and runPackDryRun handle success and failure formats', () => {
    // pnpm non-zero / null stdout
    mockState.spawnSync = () => ({ status: 1, stdout: null })
    assert.equal(packWithPnpm('/tmp/pkg'), undefined)

    // pnpm missing braces
    mockState.spawnSync = () => ({ status: 0, stdout: 'no json here' })
    assert.equal(packWithPnpm('/tmp/pkg'), undefined)

    // pnpm invalid JSON between braces
    mockState.spawnSync = () => ({ status: 0, stdout: '{not-valid}' })
    assert.equal(packWithPnpm('/tmp/pkg'), undefined)

    // pnpm valid JSON without files array
    mockState.spawnSync = () => ({ status: 0, stdout: '{"name":"x"}' })
    assert.equal(packWithPnpm('/tmp/pkg'), undefined)

    // pnpm valid JSON wrapped by lifecycle script stdout and firewall banner
    mockState.spawnSync = () => ({
      status: 0,
      stdout:
        '$ node build.mjs\n{"name":"x","files":[{"path":"dist/index.js"}]}\ndone\n',
    })
    assert.deepEqual(packWithPnpm('/tmp/pkg'), {
      name: 'x',
      files: [{ path: 'dist/index.js' }],
    })

    // npm non-zero / null stdout
    mockState.spawnSync = () => ({ status: 1, stdout: null })
    assert.equal(packWithNpm('/tmp/pkg'), undefined)

    // npm invalid JSON
    mockState.spawnSync = () => ({ status: 0, stdout: 'not-json' })
    assert.equal(packWithNpm('/tmp/pkg'), undefined)

    // npm empty array / empty object
    mockState.spawnSync = () => ({ status: 0, stdout: '[]' })
    assert.equal(packWithNpm('/tmp/pkg'), undefined)
    mockState.spawnSync = () => ({ status: 0, stdout: '{}' })
    assert.equal(packWithNpm('/tmp/pkg'), undefined)

    // npm <=11 array output
    mockState.spawnSync = () => ({
      status: 0,
      stdout: JSON.stringify([{ files: [{ path: 'README.md' }] }]),
    })
    assert.deepEqual(packWithNpm('/tmp/pkg'), {
      files: [{ path: 'README.md' }],
    })

    // npm 12 keyed object output
    mockState.spawnSync = () => ({
      status: 0,
      stdout: JSON.stringify({ pkg: { files: [{ path: 'LICENSE' }] } }),
    })
    assert.deepEqual(packWithNpm('/tmp/pkg'), {
      files: [{ path: 'LICENSE' }],
    })

    // runPackDryRun falls back to npm when pnpm fails, and returns undefined if both fail
    mockState.spawnSync = command => {
      if (command === 'pnpm') {
        return { status: 1, stdout: '' }
      }
      return {
        status: 0,
        stdout: JSON.stringify([{ files: [{ path: 'package.json' }] }]),
      }
    }
    assert.deepEqual(runPackDryRun('/tmp/pkg'), {
      files: [{ path: 'package.json' }],
    })

    mockState.spawnSync = () => ({ status: 1, stdout: '' })
    assert.equal(runPackDryRun('/tmp/pkg'), undefined)
  })

  it('matchesAny handles bare names, trailing slashes, leading ./, and globs', () => {
    const paths = ['dist/index.js', 'dist/sub/util.js', 'bin', 'CHANGELOG.md']
    assert.equal(matchesAny(paths, 'dist'), true)
    assert.equal(matchesAny(paths, './dist/'), true)
    assert.equal(matchesAny(paths, 'bin/'), true)
    assert.equal(matchesAny(paths, '*.md'), true)
    assert.equal(matchesAny(paths, 'dist/*.js'), true)
    assert.equal(matchesAny(paths, 'dist/**/*.js'), true)
    assert.equal(matchesAny(paths, 'dist/**/index.js'), true)
    assert.equal(matchesAny(paths, 'src/**'), false)
  })

  it('checkPackage detects overshoot, undershoot (except unbuilt output dirs), and missing essentials', t => {
    const pkgDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-check-'))
    t.after(() => rmSync(pkgDir, { recursive: true, force: true }))

    const cleanFindings: Parameters<typeof checkPackage>[3] = []
    checkPackage(
      pkgDir,
      { name: 'clean-pkg', files: ['dist', 'src/index.js'] },
      {
        files: [
          { path: 'README.md' },
          { path: 'LICENSE.md' },
          { path: 'dist/index.js' },
          { path: 'src/index.js' },
        ],
      },
      cleanFindings,
    )
    assert.deepEqual(cleanFindings, [])

    // Unbuilt `dist` dir absent on disk should not trigger undershoot,
    // while `build` present on disk with empty output DOES trigger undershoot.
    mkdirSync(path.join(pkgDir, 'build'), { recursive: true })
    const findings: Parameters<typeof checkPackage>[3] = []
    checkPackage(
      pkgDir,
      {
        files: ['./dist', 'build', 'missing.js'],
      },
      {
        files: [{ path: 'test/foo.test.mts' }, { path: 'scripts/dev.mts' }],
      },
      findings,
    )

    assert.equal(findings.filter(f => f.kind === 'overshoot').length, 2)
    assert.deepEqual(
      findings.filter(f => f.kind === 'undershoot').map(f => f.pkgName),
      [path.basename(pkgDir), path.basename(pkgDir)],
    )
    assert.equal(findings.filter(f => f.kind === 'missing_essential').length, 2)
  })

  it('computeCanonicalFiles, shouldSkip, and rewriteFilesAllowlist behave deterministically', t => {
    assert.equal(shouldSkip({ private: true }), true)
    assert.equal(shouldSkip({ os: ['linux'] }), true)
    assert.equal(shouldSkip({ cpu: ['x64'] }), true)
    assert.equal(shouldSkip({ name: 'pub' }), false)

    assert.deepEqual(
      computeCanonicalFiles({
        files: [
          { path: 'README.md' },
          { path: 'LICENCE.txt' },
          { path: 'CHANGELOG.md' },
          { path: 'package.json' },
          { path: 'tests/a.test.js' },
          { path: 'dist/b.js' },
          { path: 'dist/a.js' },
          { path: 'index.d.ts' },
        ],
      }),
      ['CHANGELOG.md', 'dist', 'index.d.ts'],
    )

    // Catalog script/test exemptions match checkPackage for @vowen/ship and @vowen/pasta.
    assert.deepEqual(
      computeCanonicalFiles(
        {
          files: [
            { path: 'README.md' },
            { path: 'LICENSE' },
            { path: 'package.json' },
            { path: 'dist/index.cjs' },
            { path: 'scripts/publish-brew.mts' },
            { path: 'scripts/publish-brew.test.mts' },
          ],
        },
        { name: '@vowen/ship', files: ['dist', 'scripts'] },
      ),
      ['dist', 'scripts'],
    )
    assert.deepEqual(
      computeCanonicalFiles(
        {
          files: [
            { path: 'README.md' },
            { path: 'LICENSE' },
            { path: 'package.json' },
            { path: 'rolldown/tests/build-report.test.mts' },
            { path: 'src/foo.test.mts' },
          ],
        },
        { name: '@vowen/pasta', files: ['rolldown'] },
      ),
      ['rolldown'],
    )

    const pkgDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-rewrite-'))
    t.after(() => rmSync(pkgDir, { recursive: true, force: true }))
    const pkgPath = path.join(pkgDir, 'package.json')
    writeFileSync(
      pkgPath,
      JSON.stringify({ name: 'rw', files: ['dist'] }, null, 2) + '\n',
      'utf8',
    )

    // Already canonical -> returns empty string.
    assert.equal(
      rewriteFilesAllowlist({
        packOut: { files: [{ path: 'dist/index.js' }, { path: 'README.md' }] },
        pkg: { name: 'rw', files: ['dist'] },
        pkgDir,
        pkgName: 'rw',
      }),
      '',
    )

    // Outdated / missing files -> rewrites package.json and returns receipt.
    const receipt = rewriteFilesAllowlist({
      packOut: {
        files: [{ path: 'dist/index.js' }, { path: 'cli.js' }],
      },
      pkg: { name: 'rw' },
      pkgDir,
      pkgName: 'rw',
    })
    assert.equal(receipt, 'rw: files = ["cli.js","dist"]')
    assert.deepEqual(JSON.parse(readFileSync(pkgPath, 'utf8')).files, [
      'cli.js',
      'dist',
    ])
  })

  it('runCheck handles skipped packages, pack_failed, clean pass, findings report, and --fix mode', t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-pfaa-run-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))

    // Root package is private (skipped); workspace has a nameless package (skipped),
    // a private package (skipped), and two publishable packages.
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'root', private: true }),
    )
    writeFileSync(
      path.join(repo, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n',
    )
    mkdirSync(path.join(repo, 'packages/nameless'), { recursive: true })
    writeFileSync(path.join(repo, 'packages/nameless/package.json'), '{}')
    mkdirSync(path.join(repo, 'packages/priv'), { recursive: true })
    writeFileSync(
      path.join(repo, 'packages/priv/package.json'),
      JSON.stringify({ name: 'priv', private: true }),
    )
    mkdirSync(path.join(repo, 'packages/pkg-ok'), { recursive: true })
    writeFileSync(
      path.join(repo, 'packages/pkg-ok/package.json'),
      JSON.stringify({ name: 'pkg-ok', files: ['dist'] }),
    )

    // 1. Clean run.
    mockState.spawnSync = () => ({
      status: 0,
      stdout: JSON.stringify({
        files: [
          { path: 'README.md' },
          { path: 'LICENSE' },
          { path: 'dist/index.js' },
        ],
      }),
    })
    assert.equal(runCheck(repo, false), 0)
    assert.deepEqual(mockState.logs.log, [
      '[check-package-files-are-allowlisted] all publishable packages OK',
    ])

    // 2. --fix when already canonical.
    clearLogs()
    assert.equal(runCheck(repo, true), 0)
    assert.deepEqual(mockState.logs.log, [
      '[check-package-files-are-allowlisted] all files: lists already canonical',
    ])

    // 3. --fix when rewrite is needed.
    clearLogs()
    writeFileSync(
      path.join(repo, 'packages/pkg-ok/package.json'),
      JSON.stringify({ name: 'pkg-ok', files: ['old'] }),
    )
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    assert.equal(runCheck(repo, true), 0)
    assert.deepEqual(mockState.logs.log, ['  pkg-ok: files = ["dist"]'])

    // 4. Report mode with pack_failed and root finding (relative path '.').
    clearLogs()
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'root-pub', files: ['missing'] }),
    )
    mockState.spawnSync = (_cmd, _args, opts) => {
      if (opts.cwd === repo) {
        return {
          status: 0,
          stdout: JSON.stringify({ files: [{ path: 'dist/a.js' }] }),
        }
      }
      return { status: 1, stdout: '' }
    }
    assert.equal(runCheck(repo, false), 1)
    assert.match(mockState.logs.fail[0]!, /finding\(s\):/)
    assert.ok(mockState.logs.log.some(line => line.includes('root-pub (.)')))
    assert.ok(
      mockState.logs.log.some(line =>
        line.includes('pkg-ok (packages/pkg-ok) [pack_failed]'),
      ),
    )
  })
})
