import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

type LogLevel = 'error' | 'fail' | 'info' | 'log' | 'warn'

interface LogEntry {
  level: LogLevel
  message: string
}

interface MockGitResult {
  status: number | null
  stdout: string | null
}

interface CatalogLockMockState {
  gitHandler:
    | ((args: readonly string[], cwd?: string) => MockGitResult)
    | undefined
  logs: LogEntry[]
  pnpmLock: string
  pnpmWorkspaceYaml: string
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.bundleCatalogPinsAreLocked.mocks')
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(
  SCRIPTS_DIR,
  'check/bundle-catalog-pins-are-locked.mts',
)

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const mockState: CatalogLockMockState = {
  gitHandler: undefined,
  logs: [],
  pnpmLock: '',
  pnpmWorkspaceYaml: '',
  repoRoot: '',
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${scriptUrl('paths.mts')}?test-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleCatalogPinsAreLocked.mocks')]
          export let REPO_ROOT = state.repoRoot
          export let PNPM_LOCK = state.pnpmLock
          export let PNPM_WORKSPACE_YAML = state.pnpmWorkspaceYaml
          export function __syncPaths() {
            REPO_ROOT = state.repoRoot
            PNPM_LOCK = state.pnpmLock
            PNPM_WORKSPACE_YAML = state.pnpmWorkspaceYaml
          }
        `,
      }
    }
    if (url === `${scriptUrl('git/exec.mts')}?test-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleCatalogPinsAreLocked.mocks')]
          export function gitSync(args, options) {
            if (!state.gitHandler) {
              return { status: 1, stdout: '' }
            }
            return state.gitHandler(args, options?.cwd)
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/script-output.mts')}?test-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bundleCatalogPinsAreLocked.mocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            log(message) { state.logs.push({ level: 'log', message }) },
            warn(message) { state.logs.push({ level: 'warn', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === pathToFileURL(TARGET_PATH).href) {
      if (specifier === '../paths.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('paths.mts')}?test-mock=1`,
        }
      }
      if (specifier === '../git/exec.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('git/exec.mts')}?test-mock=1`,
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/script-output.mts')}?test-mock=1`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = await import(pathToFileURL(TARGET_PATH).href)
const mockedPaths = (await import(`${scriptUrl('paths.mts')}?test-mock=1`)) as {
  __syncPaths: () => void
}

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-catalog-pins-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function configurePaths(repoRoot: string): void {
  mockState.repoRoot = repoRoot
  mockState.pnpmWorkspaceYaml = path.join(repoRoot, 'pnpm-workspace.yaml')
  mockState.pnpmLock = path.join(repoRoot, 'pnpm-lock.yaml')
  mockedPaths.__syncPaths()
}

function resetContext(t: test.TestContext): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  mockState.logs = []
  mockState.gitHandler = undefined
  process.exitCode = undefined
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    mockState.logs = []
    mockState.gitHandler = undefined
  })
}

test('catalogEntryDepPath handles standard, npm-aliased, and versionless npm specifiers', () => {
  assert.equal(
    mod.catalogEntryDepPath({
      catalog: 'default',
      name: 'zod',
      specifier: '^3.23.0',
      version: '3.23.8',
    }),
    'zod@3.23.8',
  )
  assert.equal(
    mod.catalogEntryDepPath({
      catalog: 'default',
      name: 'my-zod',
      specifier: 'npm:zod@^3.23.0',
      version: '3.23.8',
    }),
    'zod@3.23.8',
  )
  assert.equal(
    mod.catalogEntryDepPath({
      catalog: 'default',
      name: 'my-scoped',
      specifier: 'npm:@scope/pkg@^1.0.0',
      version: '1.2.3',
    }),
    '@scope/pkg@1.2.3',
  )
  assert.equal(
    mod.catalogEntryDepPath({
      catalog: 'default',
      name: 'my-bare-scoped',
      specifier: 'npm:@scope/pkg',
      version: '1.0.0',
    }),
    '@scope/pkg@1.0.0',
  )
})

test('auditCatalogAgainstLockfile reports sorted specifier-drift and unresolved-version findings', () => {
  const workspaceYaml = [
    'catalog:',
    '  alpha: ^2.0.0',
    '  beta: ^1.0.0',
    '  linked-pkg: ^1.0.0',
    '  ref-alias: catalog:default',
    'catalogs:',
    '  tools:',
    '    zebra: ^3.0.0',
    '    missing-ver: ^4.0.0',
    '',
  ].join('\n')

  const lockfileYaml = [
    "lockfileVersion: '9.0'",
    '',
    'catalogs:',
    '  tools:',
    '    zebra:',
    '      specifier: ^2.0.0',
    '      version: 2.1.0',
    '    missing-ver:',
    '      specifier: ^4.0.0',
    '      version: 4.0.1',
    '  default:',
    '    beta:',
    '      specifier: ^1.0.0',
    '      version: 1.0.5',
    '    alpha:',
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    '    linked-pkg:',
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    '    ref-alias:',
    '      specifier: catalog:default',
    '      version: 1.0.5',
    '',
    'packages:',
    '  beta@1.0.5:',
    '    resolution: {integrity: sha512-beta}',
    '  ref-alias@1.0.5:',
    '    resolution: {integrity: sha512-ref}',
    '',
  ].join('\n')

  const findings = mod.auditCatalogAgainstLockfile({
    lockfileYaml,
    workspaceYaml,
    workspaceLinkedCatalogEntries: new Set([
      JSON.stringify(['default', 'linked-pkg']),
    ]),
  })

  assert.deepEqual(findings, [
    {
      catalog: 'default',
      kind: 'specifier-drift',
      locked: '^1.0.0',
      name: 'alpha',
      wanted: '^2.0.0',
    },
    {
      catalog: 'tools',
      kind: 'unresolved-version',
      locked: 'missing-ver@4.0.1',
      name: 'missing-ver',
      wanted: '',
    },
    {
      catalog: 'tools',
      kind: 'specifier-drift',
      locked: '^2.0.0',
      name: 'zebra',
      wanted: '^3.0.0',
    },
  ])
})

test('readCommittedLockfile prefers git HEAD, falls back to working tree, or returns undefined', t => {
  const dir = makeTempDir(t)
  const lockPath = path.join(dir, 'pnpm-lock.yaml')

  mockState.gitHandler = args => {
    assert.deepEqual(args, ['show', 'HEAD:pnpm-lock.yaml'])
    return { status: 0, stdout: "lockfileVersion: '9.0'\n" }
  }
  assert.deepEqual(mod.readCommittedLockfile(lockPath, dir), {
    origin: 'committed',
    text: "lockfileVersion: '9.0'\n",
  })

  mockState.gitHandler = () => ({ status: 1, stdout: '' })
  assert.equal(mod.readCommittedLockfile(lockPath, dir), undefined)

  writeFileSync(lockPath, "lockfileVersion: '9.0'\n# working\n")
  assert.deepEqual(mod.readCommittedLockfile(lockPath, dir), {
    origin: 'working-tree',
    text: "lockfileVersion: '9.0'\n# working\n",
  })
})

test('main handles missing workspace, missing lockfile, and quiet flag', async t => {
  resetContext(t)
  const dir = makeTempDir(t)
  configurePaths(dir)

  // Missing pnpm-workspace.yaml (non-quiet, then quiet)
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /no pnpm-workspace\.yaml/)

  mockState.logs = []
  process.argv = ['node', 'script.mts', '--quiet']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 0)

  // Workspace exists, missing pnpm-lock.yaml (non-quiet, then quiet)
  writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'catalog:\n')
  mockState.gitHandler = () => ({ status: 1, stdout: null })
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /no pnpm-lock\.yaml/)

  mockState.logs = []
  process.argv = ['node', 'script.mts', '--quiet']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 0)
})

test('main handles clean pass and finding reports for both default and named catalogs', async t => {
  resetContext(t)
  const dir = makeTempDir(t)
  configurePaths(dir)

  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    ['catalog:', '  zod: ^3.23.0', ''].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    [
      "lockfileVersion: '9.0'",
      'catalogs:',
      '  default:',
      '    zod:',
      '      specifier: ^3.23.0',
      '      version: 3.23.8',
      'packages:',
      '  zod@3.23.8:',
      '    resolution: {integrity: sha512-zod}',
      '',
    ].join('\n'),
  )

  mockState.gitHandler = () => ({ status: 1, stdout: '' })
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.match(
    mockState.logs[0]!.message,
    /working-tree pnpm-lock\.yaml satisfies/,
  )

  mockState.logs = []
  process.argv = ['node', 'script.mts', '--quiet']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 0)

  // Now test failure output with both default and named catalog findings
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'catalog:',
      '  zod: ^4.0.0',
      'catalogs:',
      '  tools:',
      '    missing: ^1.0.0',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    [
      "lockfileVersion: '9.0'",
      'catalogs:',
      '  default:',
      '    zod:',
      '      specifier: ^3.23.0',
      '      version: 3.23.8',
      '  tools:',
      '    missing:',
      '      specifier: ^1.0.0',
      '      version: 1.0.0',
      'packages:',
      '  zod@3.23.8:',
      '    resolution: {integrity: sha512-zod}',
      '',
    ].join('\n'),
  )
  mockState.logs = []
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 1)
  const failText = mockState.logs.map(l => l.message).join('\n')
  assert.match(failText, /2 catalog pin\(s\)/)
  assert.match(
    failText,
    /zod: catalog pins \^4\.0\.0, lockfile resolved \^3\.23\.0/,
  )
  assert.match(
    failText,
    /tools\.missing: lockfile resolves missing@1\.0\.0 with no resolution entry/,
  )
})

test('main validates workspace link evidence for working-tree lockfile and exercises edge cases', async t => {
  resetContext(t)
  const dir = makeTempDir(t)
  const outside = makeTempDir(t)
  configurePaths(dir)

  // Root package.json + valid workspace packages + excluded + non-package + escaping symlink
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'root-pkg', version: '0.1.0' }),
  )
  mkdirSync(path.join(dir, 'packages/pkg-a'), { recursive: true })
  writeFileSync(
    path.join(dir, 'packages/pkg-a/package.json'),
    JSON.stringify({ name: '@ws/a', version: '1.2.3' }),
  )
  mkdirSync(path.join(dir, 'packages/pkg-b'), { recursive: true })
  writeFileSync(
    path.join(dir, 'packages/pkg-b/package.json'),
    JSON.stringify({ name: '@ws/b', version: '2.0.0' }),
  )
  mkdirSync(path.join(dir, 'packages/empty-dir'), { recursive: true })
  mkdirSync(path.join(dir, 'packages/excluded'), { recursive: true })
  writeFileSync(
    path.join(dir, 'packages/excluded/package.json'),
    JSON.stringify({ name: '@ws/excluded', version: '1.0.0' }),
  )
  mkdirSync(path.join(dir, 'packages/bad-json'), { recursive: true })
  writeFileSync(path.join(dir, 'packages/bad-json/package.json'), '{not-json')
  mkdirSync(path.join(dir, 'packages/arr-json'), { recursive: true })
  writeFileSync(path.join(dir, 'packages/arr-json/package.json'), '[]')
  mkdirSync(path.join(dir, 'packages/no-manifest'), { recursive: true })
  // Symlinked directory pointing outside repoRoot
  writeFileSync(
    path.join(outside, 'package.json'),
    JSON.stringify({ name: '@ws/outside', version: '1.0.0' }),
  )
  symlinkSync(outside, path.join(dir, 'packages/escape-dir'))
  // Workspace package whose package.json is a symlink outside repoRoot
  mkdirSync(path.join(dir, 'packages/escape-manifest'), { recursive: true })
  symlinkSync(
    path.join(outside, 'package.json'),
    path.join(dir, 'packages/escape-manifest/package.json'),
  )

  const workspaceYaml = [
    'packages:',
    '  - packages/*',
    '  - "!packages/excluded"',
    'catalog:',
    "  '@ws/a': ^1.2.3",
    "  '@ws/no-importer': ^1.0.0",
    "  '@ws/bad-link-spec': ^1.0.0",
    "  '@ws/abs-importer': ^1.0.0",
    "  '@ws/outside-importer': ^1.0.0",
    "  '@ws/empty-link': ^1.0.0",
    "  '@ws/outside-target': ^1.0.0",
    "  '@ws/missing-target': ^1.0.0",
    "  '@ws/bad-json': ^1.0.0",
    "  '@ws/arr-json': ^1.0.0",
    "  '@ws/escape-manifest': ^1.0.0",
    'catalogs:',
    '  named:',
    "    '@ws/b': ^2.0.0",
    '',
  ].join('\n')
  writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), workspaceYaml)

  const lockfileYaml = [
    "lockfileVersion: '9.0'",
    'catalogs:',
    '  default:',
    "    '@ws/a':",
    '      specifier: ^1.2.3',
    '      version: 1.2.3',
    "    '@ws/no-importer':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/bad-link-spec':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/abs-importer':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/outside-importer':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/empty-link':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/outside-target':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/missing-target':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/bad-json':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/arr-json':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/escape-manifest':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    '  named:',
    "    '@ws/b':",
    '      specifier: ^2.0.0',
    '      version: 2.0.0',
    'importers:',
    '  .:',
    '    dependencies:',
    "      '@ws/a':",
    '        specifier: catalog:default',
    '        version: link:packages/pkg-a',
    "      '@ws/b':",
    '        specifier: catalog:named',
    '        version: link:packages/pkg-b',
    "      '@ws/bad-link-spec':",
    '        specifier: catalog:',
    '        version: 1.0.0',
    "      '@ws/empty-link':",
    '        specifier: catalog:',
    '        version: link:',
    "      '@ws/outside-target':",
    '        specifier: catalog:',
    '        version: link:../outside',
    "      '@ws/missing-target':",
    '        specifier: catalog:',
    '        version: link:packages/does-not-exist',
    "      '@ws/bad-json':",
    '        specifier: catalog:',
    '        version: link:packages/bad-json',
    "      '@ws/arr-json':",
    '        specifier: catalog:',
    '        version: link:packages/arr-json',
    "      '@ws/escape-manifest':",
    '        specifier: catalog:',
    '        version: link:packages/escape-manifest',
    '  /abs/importer:',
    '    dependencies:',
    "      '@ws/abs-importer':",
    '        specifier: catalog:',
    '        version: link:packages/pkg-a',
    '  ../outside-imp:',
    '    dependencies:',
    "      '@ws/outside-importer':",
    '        specifier: catalog:',
    '        version: link:packages/pkg-a',
    '',
  ].join('\n')
  writeFileSync(path.join(dir, 'pnpm-lock.yaml'), lockfileYaml)

  mockState.gitHandler = () => ({ status: 1, stdout: '' })
  process.argv = ['node', 'script.mts']
  await mod.main()

  assert.equal(process.exitCode, 1)
  const output = mockState.logs.map(l => l.message).join('\n')
  // @ws/a and @ws/b should be satisfied by workspace link evidence!
  assert.doesNotMatch(output, / {2}@ws\/a:/)
  assert.doesNotMatch(output, / {2}@ws\/b:/)
  // All the invalid/missing links should be reported as unresolved
  assert.match(output, /@ws\/no-importer/)
  assert.match(output, /@ws\/bad-link-spec/)
  assert.match(output, /@ws\/abs-importer/)
  assert.match(output, /@ws\/outside-importer/)
  assert.match(output, /@ws\/empty-link/)
  assert.match(output, /@ws\/outside-target/)
  assert.match(output, /@ws\/missing-target/)
  assert.match(output, /@ws\/bad-json/)
  assert.match(output, /@ws\/arr-json/)
  assert.match(output, /@ws\/escape-manifest/)
})

test('main handles committed lockfile workspace evidence, missing committed workspace, and empty packages', async t => {
  resetContext(t)
  const dir = makeTempDir(t)
  configurePaths(dir)

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@ws/root-linked', version: '1.0.0' }),
  )
  mkdirSync(path.join(dir, 'packages/a'), { recursive: true })
  writeFileSync(
    path.join(dir, 'packages/a/package.json'),
    JSON.stringify({ name: '@ws/a', version: '1.0.0' }),
  )
  const wsYaml = [
    'packages:',
    '  - packages/*',
    'catalog:',
    "  '@ws/a': ^1.0.0",
    "  '@ws/root-linked': ^1.0.0",
    '',
  ].join('\n')
  writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), wsYaml)

  const lockYaml = [
    "lockfileVersion: '9.0'",
    'catalogs:',
    '  default:',
    "    '@ws/a':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    "    '@ws/root-linked':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    'importers:',
    '  .:',
    '    dependencies:',
    "      '@ws/a':",
    '        specifier: catalog:',
    '        version: link:packages/a',
    '  packages/a:',
    '    dependencies:',
    "      '@ws/root-linked':",
    '        specifier: catalog:',
    '        version: link:../..',
    '',
  ].join('\n')

  // 1. Committed lockfile + committed workspace + committed manifests
  mockState.gitHandler = args => {
    const ref = args[1]
    if (ref === 'HEAD:pnpm-lock.yaml') {
      return { status: 0, stdout: lockYaml }
    }
    if (ref === 'HEAD:pnpm-workspace.yaml') {
      return { status: 0, stdout: wsYaml }
    }
    if (ref === 'HEAD:packages/a/package.json') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: '@ws/a', version: '1.0.0' }),
      }
    }
    if (ref === 'HEAD:package.json') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: '@ws/root-linked', version: '1.0.0' }),
      }
    }
    return { status: 1, stdout: '' }
  }
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.match(
    mockState.logs[0]!.message,
    /committed pnpm-lock\.yaml satisfies/,
  )

  // 2. Committed lockfile when HEAD:pnpm-workspace.yaml is missing -> empty evidence -> fails
  mockState.logs = []
  process.exitCode = undefined
  mockState.gitHandler = args => {
    if (args[1] === 'HEAD:pnpm-lock.yaml') {
      return { status: 0, stdout: lockYaml }
    }
    return { status: 1, stdout: '' }
  }
  await mod.main()
  assert.equal(process.exitCode, 1)

  // 3. Committed lockfile when repoRoot does not exist -> realpathSync catch -> empty evidence -> fails
  mockState.logs = []
  process.exitCode = undefined
  const missingRoot = path.join(dir, 'nonexistent-root')
  mockState.repoRoot = missingRoot
  mockedPaths.__syncPaths()
  mockState.gitHandler = args => {
    if (args[1] === 'HEAD:pnpm-lock.yaml') {
      return { status: 0, stdout: lockYaml }
    }
    if (args[1] === 'HEAD:pnpm-workspace.yaml') {
      return { status: 0, stdout: wsYaml }
    }
    return { status: 1, stdout: '' }
  }
  await mod.main()
  assert.equal(process.exitCode, 1)

  // 4. Empty packages list in workspace yaml (no packages: block) -> only root package dir
  configurePaths(dir)
  mockState.logs = []
  process.exitCode = undefined
  const wsNoPackages = ['catalog:', "  '@ws/root-linked': ^1.0.0", ''].join(
    '\n',
  )
  const lockRootOnly = [
    "lockfileVersion: '9.0'",
    'catalogs:',
    '  default:',
    "    '@ws/root-linked':",
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    'importers:',
    '  packages/a:',
    '    dependencies:',
    "      '@ws/root-linked':",
    '        specifier: catalog:',
    '        version: link:../..',
    '',
  ].join('\n')
  writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), wsNoPackages)
  mockState.gitHandler = args => {
    if (args[1] === 'HEAD:pnpm-lock.yaml') {
      return { status: 0, stdout: lockRootOnly }
    }
    if (args[1] === 'HEAD:pnpm-workspace.yaml') {
      return { status: 0, stdout: wsNoPackages }
    }
    if (args[1] === 'HEAD:package.json') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: '@ws/root-linked', version: '1.0.0' }),
      }
    }
    return { status: 1, stdout: '' }
  }
  await mod.main()
  assert.equal(process.exitCode, 0)
})

test('CLI entrypoint responds to --describe --json in subprocess', () => {
  const res = spawnSync(
    process.execPath,
    [TARGET_PATH, '--describe', '--json'],
    { encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as { name: string }
  assert.equal(parsed.name, 'bundle-catalog-pins-are-locked.mts')
})
