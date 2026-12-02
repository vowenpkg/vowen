import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

interface DepSpecsMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawnError: Error | null
  spawnStdout: string | undefined
  substeps: string[]
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.dependencySpecsMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-specs-'))

const mockState: DepSpecsMockState = {
  debugCalls: [],
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnError: null,
  spawnStdout: '',
  substeps: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:dep-specs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:dep-specs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:dep-specs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:dep-specs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.warns.push(msg),
              error: msg => state.fails.push(msg),
              fail: msg => state.fails.push(msg),
              substep: msg => state.substeps.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:dep-specs-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:dep-specs-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dependencySpecsMocks')]
          export async function spawn() {
            if (state.spawnError) {
              throw state.spawnError
            }
            return { stdout: state.spawnStdout }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/dependency-specs-are-registry-or-workspace.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:dep-specs-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectDevDependencyCatalogViolations,
  collectLockfileViolations,
  collectManifestViolations,
  isRegistryRangeSpec,
  isSkippedPath,
  isWorkspaceRangeSpec,
  localPathProtocol,
  parseLockfileLinks,
  resolveLinkTarget,
  trackedPackageDirs,
} =
  await import('../../../../.vowen/scripts/check/dependency-specs-are-registry-or-workspace.mts')

function writeRepoFile(relPath: string, content: string): void {
  const fullPath = path.join(tempRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

function resetTempRepo(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('dependency-specs-are-registry-or-workspace', () => {
  beforeEach(() => {
    mockState.debugCalls.length = 0
    mockState.fails.length = 0
    mockState.logs.length = 0
    mockState.substeps.length = 0
    mockState.warns.length = 0
    mockState.spawnError = null
    mockState.spawnStdout = ''
    process.exitCode = undefined
    resetTempRepo()
  })

  it('registers entrypoint with runMain and re-exports spec helpers', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(typeof isRegistryRangeSpec, 'function')
    assert.equal(typeof isWorkspaceRangeSpec, 'function')
    assert.equal(typeof localPathProtocol, 'function')
  })

  it('identifies skipped paths across vendor and fixture segments', () => {
    assert.equal(isSkippedPath('node_modules/pkg/package.json'), true)
    assert.equal(isSkippedPath('packages\\foo\\fixtures\\package.json'), true)
    assert.equal(isSkippedPath('test/__fixtures__/package.json'), true)
    assert.equal(isSkippedPath('external/a/package.json'), true)
    assert.equal(isSkippedPath('third_party/a/package.json'), true)
    assert.equal(isSkippedPath('upstream/a/package.json'), true)
    assert.equal(isSkippedPath('vendor/a/package.json'), true)
    assert.equal(isSkippedPath('packages/app/package.json'), false)
  })

  it('collects devDependency catalog violations while allowing catalog: and workspace pins', () => {
    assert.deepEqual(
      collectDevDependencyCatalogViolations('package.json', '{bad'),
      [],
    )
    assert.deepEqual(
      collectDevDependencyCatalogViolations('package.json', 'null'),
      [],
    )
    assert.deepEqual(
      collectDevDependencyCatalogViolations('package.json', '[]'),
      [],
    )
    assert.deepEqual(
      collectDevDependencyCatalogViolations(
        'package.json',
        JSON.stringify({ devDependencies: ['bad'] }),
      ),
      [],
    )
    assert.deepEqual(
      collectDevDependencyCatalogViolations(
        'package.json',
        JSON.stringify({ devDependencies: null }),
      ),
      [],
    )

    const violations = collectDevDependencyCatalogViolations(
      'package.json',
      JSON.stringify({
        devDependencies: {
          ok: 'catalog:',
          sibling: 'workspace:1.2.3',
          pinned: '1.2.3',
          nonString: 42,
        },
      }),
    )
    assert.equal(violations.length, 2)
    assert.equal(violations[0]?.subject, 'devDependencies.pinned')
    assert.equal(violations[0]?.value, '1.2.3')
    assert.equal(violations[0]?.kind, 'dev-dependency-not-catalog')
    assert.equal(violations[1]?.subject, 'devDependencies.nonString')
    assert.equal(violations[1]?.value, '42')
  })

  it('collects manifest violations and warns on unparseable package.json', () => {
    const bad = collectManifestViolations('broken/package.json', '{invalid')
    assert.deepEqual(bad, [])
    assert.equal(mockState.warns.length, 1)
    assert.match(
      mockState.warns[0] ?? '',
      /skipping unparseable broken\/package\.json/,
    )

    const findings = collectManifestViolations(
      'packages/a/package.json',
      JSON.stringify({
        dependencies: {
          local: 'link:../b',
          floating: '^1.2.3',
          wsRange: 'workspace:*',
          wsPin: 'workspace:2.0.0',
          exact: '1.0.0',
        },
        peerDependencies: {
          react: '^19.0.0',
        },
      }),
    )
    assert.deepEqual(
      findings.map(item => ({ kind: item.kind, subject: item.subject })),
      [
        { kind: 'local-path', subject: 'dependencies.local' },
        { kind: 'registry-range', subject: 'dependencies.floating' },
        { kind: 'workspace-range', subject: 'dependencies.wsRange' },
        { kind: 'workspace-pin', subject: 'dependencies.wsPin' },
      ],
    )
  })

  it('resolves lockfile link targets relative to importer directory', () => {
    assert.equal(resolveLinkTarget('.', 'link:packages/foo'), 'packages/foo')
    assert.equal(
      resolveLinkTarget('napi/decmpfs', 'link:../darwin-arm64'),
      'napi/darwin-arm64',
    )
    assert.equal(
      resolveLinkTarget('packages/a', 'file:./local'),
      'packages/a/local',
    )
  })

  it('parses link: and file: entries only inside the importers block', () => {
    const lockfile = [
      'lockfileVersion: "9.0"',
      'packages:',
      '  ignored:',
      '    version: link:../should-ignore',
      'importers:',
      '    version: link:before-importer-ignored',
      '  .:',
      '    dependencies:',
      "      'pkg-a':",
      '        specifier: workspace:*',
      '        version: link:packages/pkg-a',
      '',
      "  'napi/decmpfs':",
      '    optionalDependencies:',
      '      native-bin:',
      '        version: file:npm/darwin-arm64',
      '  packages/empty: {}',
      'snapshots:',
      '  pkg-a:',
      '    version: link:../outside-importers',
    ].join('\r\n')

    const links = parseLockfileLinks(lockfile)
    assert.deepEqual(links, [
      {
        importer: '.',
        line: 11,
        name: 'pkg-a',
        target: 'packages/pkg-a',
        value: 'link:packages/pkg-a',
      },
      {
        importer: 'napi/decmpfs',
        line: 16,
        name: 'native-bin',
        target: 'napi/decmpfs/npm/darwin-arm64',
        value: 'file:npm/darwin-arm64',
      },
    ])
  })

  it('collects lockfile violations for file: links and untracked link: targets', () => {
    const trackedDirs = trackedPackageDirs([
      'README.md',
      'package.json',
      'packages\\tracked\\package.json',
    ])
    assert.deepEqual([...trackedDirs].toSorted(), ['', 'packages/tracked'])

    const violations = collectLockfileViolations(
      'pnpm-lock.yaml',
      [
        {
          importer: '.',
          line: 10,
          name: 'tracked-pkg',
          target: 'packages/tracked',
          value: 'link:packages/tracked',
        },
        {
          importer: '.',
          line: 15,
          name: '',
          target: 'packages/untracked',
          value: 'link:packages/untracked',
        },
        {
          importer: 'apps/web',
          line: 22,
          name: 'file-named',
          target: 'packages/tracked',
          value: 'file:../../packages/tracked',
        },
        {
          importer: 'apps/web',
          line: 25,
          name: '',
          target: 'packages/anon-file',
          value: 'file:../../packages/anon-file',
        },
      ],
      trackedDirs,
    )

    assert.equal(violations.length, 3)
    assert.equal(violations[0]?.subject, 'packages/untracked')
    assert.match(violations[0]?.detail ?? '', /untracked dir/)
    assert.equal(violations[1]?.subject, 'file-named')
    assert.match(violations[1]?.detail ?? '', /`file:` is disallowed outright/)
    assert.equal(violations[2]?.subject, 'packages/anon-file')
  })

  it('returns early when git ls-files fails', async () => {
    mockState.spawnError = new Error('git unavailable')

    await mockState.runMainCalls[0]!.fn()

    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.fails.length, 0)
    assert.equal(process.exitCode, undefined)
  })

  it('passes cleanly on empty or compliant repository and respects --quiet', async t => {
    const origArgv = process.argv
    t.after(() => {
      process.argv = origArgv
    })

    mockState.spawnStdout = undefined
    process.argv = ['node', 'script.mts']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(process.exitCode, undefined)

    mockState.debugCalls.length = 0
    writeRepoFile(
      'package.json',
      JSON.stringify({
        dependencies: { a: '1.0.0' },
        devDependencies: { b: 'catalog:' },
      }),
    )
    mockState.spawnStdout = [
      'README.md',
      'fixtures/package.json',
      'missing/package.json',
      'package.json',
      '',
    ].join('\n')
    process.argv = ['node', 'script.mts', '--quiet']
    await mockState.runMainCalls[0]!.fn()

    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.fails.length, 0)
    assert.equal(process.exitCode, undefined)
  })

  it('reports advisory ranges/workspace pins without failing and fails on blocking violations', async t => {
    const origArgv = process.argv
    t.after(() => {
      process.argv = origArgv
    })
    process.argv = ['node', 'script.mts']

    // Advisory-only case: workspace-pin and registry-range, zero blocking.
    writeRepoFile(
      'package.json',
      JSON.stringify({
        dependencies: {
          floating: '^1.2.3',
        },
        devDependencies: {
          sibling: 'workspace:1.0.0',
        },
      }),
    )
    mockState.spawnStdout = 'package.json\n'
    await mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.warns.length, 2)
    assert.equal(mockState.substeps.length, 2)
    assert.equal(mockState.debugCalls.length, 1)

    // Blocking case: deduplicated devDependency violation + lockfile violation + advisories.
    mockState.debugCalls.length = 0
    mockState.fails.length = 0
    mockState.logs.length = 0
    mockState.substeps.length = 0
    mockState.warns.length = 0
    writeRepoFile(
      'package.json',
      JSON.stringify({
        dependencies: {
          floating: '^2.0.0',
          sibling: 'workspace:1.0.0',
        },
        devDependencies: {
          nonCatalogRange: '^3.0.0',
        },
      }),
    )
    writeRepoFile(
      'pnpm-lock.yaml',
      [
        'importers:',
        '  .:',
        '    dependencies:',
        '      local-untracked:',
        '        version: link:packages/ghost',
      ].join('\n'),
    )
    mockState.spawnStdout = 'package.json\npnpm-lock.yaml\n'
    await mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0] ?? '', /dependency policy violations found/)
    assert.equal(mockState.warns.length, 2)
    assert.ok(
      mockState.substeps.some(line =>
        line.includes('devDependencies.nonCatalogRange'),
      ),
    )
    assert.ok(mockState.substeps.some(line => line.includes('local-untracked')))
    assert.ok(mockState.logs.some(line => line.startsWith('What:')))
    assert.ok(mockState.logs.some(line => line.startsWith('Worked example')))
    process.exitCode = undefined
  })
})
