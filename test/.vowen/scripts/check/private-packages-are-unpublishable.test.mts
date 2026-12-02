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
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { writeUnlessMirrored as realWriteUnlessMirrored } from '../../../../.vowen/scripts/fs/synced-mirrors.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ message: unknown; ns: string }>
  gitSyncResult: { status: number | null; stdout: string | null | undefined }
  isMain: boolean
  logs: {
    error: string[]
    fail: string[]
    substep: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  skippedMirrors: Array<{ checkName: string; skipped: readonly string[] }>
  unwritableRelPaths: Set<string>
}

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-private-pkgs-test-'),
)

const MOCK_KEY = Symbol.for('vowen.test.privatePackagesAreUnpublishable')
const REAL_WRITE_KEY = Symbol.for(
  'vowen.test.privatePackagesRealWriteUnlessMirrored',
)

const state: MockState = {
  debugCalls: [],
  gitSyncResult: { status: 0, stdout: '' },
  isMain: true,
  logs: { error: [], fail: [], substep: [] },
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  skippedMirrors: [],
  unwritableRelPaths: new Set(),
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[REAL_WRITE_KEY] = realWriteUnlessMirrored

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/private-packages-are-unpublishable.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SYNCED_MIRRORS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/synced-mirrors.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?private-pkgs-mock=1'

const MOCKED_URLS = new Set([
  LOGGER_URL,
  DEBUG_URL,
  GIT_EXEC_URL,
  PATHS_URL,
  SYNCED_MIRRORS_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          const logger = {
            fail: msg => s.logs.fail.push(String(msg)),
            error: msg => s.logs.error.push(String(msg)),
            substep: msg => s.logs.substep.push(String(msg)),
            info: () => {},
            log: () => {},
            warn: () => {},
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          export function debugNs(ns, message) {
            s.debugCalls.push({ ns, message })
          }
        `,
      }
    }
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          export function gitSync() { return s.gitSyncResult }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${SYNCED_MIRRORS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          const realWrite = globalThis[Symbol.for('vowen.test.privatePackagesRealWriteUnlessMirrored')]
          export function writeUnlessMirrored(absPath, content) {
            const rel = path.relative(s.repoRoot, absPath).replaceAll('\\\\', '/')
            if (s.unwritableRelPaths.has(rel)) {
              return false
            }
            return realWrite(absPath, content)
          }
          export function reportSkippedMirrors(checkName, skipped) {
            s.skippedMirrors.push({ checkName, skipped: [...skipped] })
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.privatePackagesAreUnpublishable')]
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
  PRIVATE_VERSION,
  applyPrivateFixes,
  deriveExplicitName,
  findViolations,
  isDeclaredVersionSource,
  isScopedName,
  isSyncedMirrorManifest,
  listTrackedManifests,
  main,
  parseTrackedManifests,
  readRepoDeclarations,
  reportPrivateViolations,
  resolveExpectedNames,
  rewriteReferences,
} =
  await import('../../../../.vowen/scripts/check/private-packages-are-unpublishable.mts')

const ORIGINAL_ARGV = [...process.argv]

function resetTempRepo(): void {
  rmSync(tempRepoRoot, { force: true, recursive: true })
  mkdirSync(tempRepoRoot, { recursive: true })
}

function writeRepoFile(relPath: string, content: string): string {
  const abs = path.join(tempRepoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

after(() => {
  process.argv = ORIGINAL_ARGV
  delete globals[MOCK_KEY]
  delete globals[REAL_WRITE_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('private-packages-are-unpublishable', () => {
  beforeEach(() => {
    resetTempRepo()
    state.debugCalls = []
    state.gitSyncResult = { status: 0, stdout: '' }
    state.logs = { error: [], fail: [], substep: [] }
    state.skippedMirrors = []
    state.unwritableRelPaths = new Set()
    process.argv = ['node', 'private-packages-are-unpublishable.mts']
  })

  afterEach(() => {
    process.argv = ORIGINAL_ARGV
  })

  it('readRepoDeclarations reads repoName and filters publishedPackages', () => {
    writeRepoFile(
      '.config/repo/vowen.json',
      JSON.stringify({
        release: { publishedPackages: ['pkg-a', 123, 'pkg-b', null] },
        repoName: 'custom-repo',
      }),
    )
    assert.deepEqual(readRepoDeclarations(tempRepoRoot), {
      publishedPackages: ['pkg-a', 'pkg-b'],
      repoName: 'custom-repo',
    })
  })

  it('readRepoDeclarations falls back to dir basename on missing or invalid config', t => {
    const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-empty-decl-'))
    t.after(() => rmSync(emptyDir, { force: true, recursive: true }))
    assert.deepEqual(readRepoDeclarations(emptyDir), {
      publishedPackages: [],
      repoName: path.basename(emptyDir),
    })

    writeRepoFile('.config/repo/vowen.json', '{not json')
    assert.deepEqual(readRepoDeclarations(tempRepoRoot), {
      publishedPackages: [],
      repoName: path.basename(tempRepoRoot),
    })

    writeRepoFile(
      '.config/repo/vowen.json',
      JSON.stringify({ release: {}, repoName: '' }),
    )
    assert.deepEqual(readRepoDeclarations(tempRepoRoot), {
      publishedPackages: [],
      repoName: path.basename(tempRepoRoot),
    })
  })

  it('deriveExplicitName derives root and directory names across path shapes', () => {
    assert.equal(deriveExplicitName('my-repo', 'package.json'), 'my-repo')
    assert.equal(deriveExplicitName('my-repo', './package.json'), 'my-repo')
    assert.equal(
      deriveExplicitName('my-repo', 'packages/acorn/test/package.json'),
      'test',
    )
    assert.equal(
      deriveExplicitName('my-repo', 'packages\\acorn\\bench\\package.json'),
      'bench',
    )
    assert.equal(deriveExplicitName('my-repo', '/package.json'), 'my-repo')
  })

  it('resolveExpectedNames resolves unique names and rejects invalid or colliding names', () => {
    const resolved = resolveExpectedNames('my-repo', [
      'package.json',
      'packages/alpha/package.json',
      'packages/alpha/package.json',
    ])
    assert.equal(resolved.get('package.json'), 'my-repo')
    assert.equal(resolved.get('packages/alpha/package.json'), 'alpha')

    assert.throws(
      () => resolveExpectedNames('my-repo', ['packages/BadName/package.json']),
      /Private package directory name is invalid for npm/,
    )
    assert.throws(
      () =>
        resolveExpectedNames('my-repo', [
          'packages/a/shared/package.json',
          'packages/b/shared/package.json',
        ]),
      /Private package directory name collides/,
    )
  })

  it('isScopedName checks leading @', () => {
    assert.equal(isScopedName('@scope/pkg'), true)
    assert.equal(isScopedName('pkg'), false)
  })

  it('isDeclaredVersionSource normalizes paths and handles missing declaration', () => {
    assert.equal(isDeclaredVersionSource('package.json', undefined), false)
    assert.equal(isDeclaredVersionSource('package.json', ''), false)
    assert.equal(
      isDeclaredVersionSource(
        'packages\\app\\package.json',
        'packages/app/package.json',
      ),
      true,
    )
    assert.equal(
      isDeclaredVersionSource(
        'packages/other/package.json',
        'packages/app/package.json',
      ),
      false,
    )
  })

  it('isSyncedMirrorManifest identifies live mirrors and excludes canonical template', () => {
    assert.equal(isSyncedMirrorManifest('.claude/hooks/package.json'), true)
    assert.equal(isSyncedMirrorManifest('.git-hooks/package.json'), true)
    assert.equal(
      isSyncedMirrorManifest('template/base/universal/.claude/package.json'),
      false,
    )
    assert.equal(isSyncedMirrorManifest('packages/app/package.json'), false)
  })

  it('listTrackedManifests handles git errors, empty stdout, mirrors, and fixtures', () => {
    state.gitSyncResult = { status: 1, stdout: 'package.json\n' }
    assert.deepEqual(listTrackedManifests(tempRepoRoot), [])

    state.gitSyncResult = { status: 0, stdout: null }
    assert.deepEqual(listTrackedManifests(tempRepoRoot), [])

    state.gitSyncResult = {
      status: 0,
      stdout: [
        'package.json',
        '  packages/app/package.json  ',
        '.claude/hooks/package.json',
        'packages/app/fixtures/package.json',
        '__fixtures__/sample/package.json',
        '',
      ].join('\r\n'),
    }
    assert.deepEqual(listTrackedManifests(tempRepoRoot), [
      'package.json',
      'packages/app/package.json',
    ])
  })

  it('findViolations flags wrong names and non-0.0.0 versions while sparing published and versionSource', () => {
    const violations = findViolations(
      'my-repo',
      ['@acme/published-priv'],
      [
        {
          name: '@acme/public-ok',
          private: false,
          relPath: 'packages/public/package.json',
          version: '1.2.3',
        },
        {
          name: undefined,
          private: true,
          relPath: 'packages/nameless/package.json',
          version: '1.0.0',
        },
        {
          name: '@acme/published-priv',
          private: true,
          relPath: 'packages/published-priv/package.json',
          version: '2.0.0',
        },
        {
          name: 'my-repo',
          private: true,
          relPath: 'package.json',
          version: '3.0.0',
        },
        {
          name: 'ok',
          private: true,
          relPath: 'packages/ok/package.json',
          version: PRIVATE_VERSION,
        },
        {
          name: '@acme/wrong-both',
          private: true,
          relPath: 'packages/target-one/package.json',
          version: '1.0.0',
        },
        {
          name: 'target-two',
          private: true,
          relPath: 'packages/target-two/package.json',
          version: '0.1.0',
        },
        {
          name: '@acme/wrong-name-only',
          private: true,
          relPath: 'packages/target-three/package.json',
          version: PRIVATE_VERSION,
        },
      ],
      'package.json',
    )

    assert.deepEqual(violations, [
      {
        actualName: '@acme/wrong-both',
        actualVersion: '1.0.0',
        expectedName: 'target-one',
        manifestPath: 'packages/target-one/package.json',
        nameWrong: true,
        versionWrong: true,
      },
      {
        actualName: 'target-two',
        actualVersion: '0.1.0',
        expectedName: 'target-two',
        manifestPath: 'packages/target-two/package.json',
        nameWrong: false,
        versionWrong: true,
      },
      {
        actualName: '@acme/wrong-name-only',
        actualVersion: '0.0.0',
        expectedName: 'target-three',
        manifestPath: 'packages/target-three/package.json',
        nameWrong: true,
        versionWrong: false,
      },
    ])
  })

  it('rewriteReferences rewrites dependency specs and throws on collision', () => {
    const manifest: Record<string, unknown> = {
      dependencies: { '@acme/old': 'workspace:*', other: '1.0.0' },
      devDependencies: 'not-an-object',
      optionalDependencies: { untouched: '1.0.0' },
    }
    assert.equal(rewriteReferences(manifest, '@acme/old', 'new-name'), true)
    assert.deepEqual(manifest['dependencies'], {
      'new-name': 'workspace:*',
      other: '1.0.0',
    })
    assert.equal(rewriteReferences(manifest, '@acme/missing', 'x'), false)

    const colliding: Record<string, unknown> = {
      devDependencies: { '@acme/old': '*', 'new-name': '*' },
    }
    assert.throws(
      () => rewriteReferences(colliding, '@acme/old', 'new-name'),
      /Dependency rename collides in devDependencies/,
    )
  })

  it('parseTrackedManifests parses valid manifests and skips invalid or missing files', () => {
    writeRepoFile(
      'package.json',
      JSON.stringify({ name: 'root-pkg', private: true, version: '1.2.3' }),
    )
    writeRepoFile(
      'packages/no-fields/package.json',
      JSON.stringify({ private: false }),
    )
    writeRepoFile('packages/bad/package.json', '{invalid json')

    const parsed = parseTrackedManifests(tempRepoRoot, [
      'package.json',
      'packages/no-fields/package.json',
      'packages/bad/package.json',
      'packages/missing/package.json',
    ])
    assert.equal(parsed.length, 2)
    assert.deepEqual(
      parsed.map(p => ({
        name: p.name,
        private: p.private,
        relPath: p.relPath,
        version: p.version,
      })),
      [
        {
          name: 'root-pkg',
          private: true,
          relPath: 'package.json',
          version: '1.2.3',
        },
        {
          name: undefined,
          private: false,
          relPath: 'packages/no-fields/package.json',
          version: PRIVATE_VERSION,
        },
      ],
    )
  })

  it('applyPrivateFixes rejects ambiguous chains, existing-package collisions, and dep collisions', () => {
    assert.throws(
      () =>
        applyPrivateFixes(
          [],
          [
            {
              actualName: 'a',
              actualVersion: '0.0.0',
              expectedName: 'b',
              manifestPath: 'packages/b/package.json',
              nameWrong: true,
              versionWrong: false,
            },
            {
              actualName: 'b',
              actualVersion: '0.0.0',
              expectedName: 'c',
              manifestPath: 'packages/c/package.json',
              nameWrong: true,
              versionWrong: false,
            },
          ],
        ),
      /Private package rename chain is ambiguous/,
    )

    assert.throws(
      () =>
        applyPrivateFixes(
          [
            {
              manifest: { name: 'taken', private: false },
              name: 'taken',
              private: false,
              relPath: 'packages/other/package.json',
              version: '1.0.0',
            },
          ],
          [
            {
              actualName: '@acme/old',
              actualVersion: '0.0.0',
              expectedName: 'taken',
              manifestPath: 'packages/taken/package.json',
              nameWrong: true,
              versionWrong: false,
            },
          ],
        ),
      /Private package rename collides with existing package/,
    )

    assert.throws(
      () =>
        applyPrivateFixes(
          [
            {
              manifest: {
                dependencies: { '@acme/old': '*', target: '*' },
                devDependencies: null,
                name: 'consumer',
              },
              name: 'consumer',
              private: false,
              relPath: 'packages/consumer/package.json',
              version: '1.0.0',
            },
          ],
          [
            {
              actualName: '@acme/old',
              actualVersion: '0.0.0',
              expectedName: 'target',
              manifestPath: 'packages/target/package.json',
              nameWrong: true,
              versionWrong: false,
            },
          ],
        ),
      /Dependency rename collides in packages\/consumer\/package\.json dependencies/,
    )
  })

  it('applyPrivateFixes renames, resets versions, updates refs, and records unwritable mirrors', () => {
    writeRepoFile(
      'packages/alpha/package.json',
      JSON.stringify({ name: '@acme/alpha', private: true, version: '1.2.0' }),
    )
    writeRepoFile(
      'packages/consumer/package.json',
      JSON.stringify({
        dependencies: { '@acme/alpha': 'workspace:*' },
        name: 'consumer',
        private: true,
        version: '0.0.0',
      }),
    )
    writeRepoFile(
      'packages/mirror/package.json',
      JSON.stringify({ name: '@acme/mirror', private: true, version: '2.0.0' }),
    )
    writeRepoFile(
      'packages/clean/package.json',
      JSON.stringify({ name: 'clean', private: true, version: '0.0.0' }),
    )

    state.unwritableRelPaths.add('packages/mirror/package.json')

    const parsed = parseTrackedManifests(tempRepoRoot, [
      'packages/alpha/package.json',
      'packages/consumer/package.json',
      'packages/mirror/package.json',
      'packages/clean/package.json',
    ])
    applyPrivateFixes(parsed, [
      {
        actualName: '@acme/alpha',
        actualVersion: '1.2.0',
        expectedName: 'alpha',
        manifestPath: 'packages/alpha/package.json',
        nameWrong: true,
        versionWrong: true,
      },
      {
        actualName: '@acme/mirror',
        actualVersion: '2.0.0',
        expectedName: 'mirror',
        manifestPath: 'packages/mirror/package.json',
        nameWrong: true,
        versionWrong: true,
      },
    ])

    const alphaJson = JSON.parse(
      readFileSync(
        path.join(tempRepoRoot, 'packages/alpha/package.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    assert.equal(alphaJson['name'], 'alpha')
    assert.equal(alphaJson['version'], '0.0.0')

    const consumerJson = JSON.parse(
      readFileSync(
        path.join(tempRepoRoot, 'packages/consumer/package.json'),
        'utf8',
      ),
    ) as { dependencies: Record<string, string> }
    assert.deepEqual(consumerJson.dependencies, { alpha: 'workspace:*' })

    assert.equal(state.debugCalls.length, 1)
    assert.match(String(state.debugCalls[0]?.message), /renamed 2, reset 2/)
    assert.deepEqual(state.skippedMirrors, [
      {
        checkName: 'private-packages-are-unpublishable',
        skipped: ['packages/mirror/package.json'],
      },
    ])
  })

  it('reportPrivateViolations formats scoped/unscoped and versioned/unversioned violations', () => {
    reportPrivateViolations([
      {
        actualName: '@acme/bad',
        actualVersion: '1.0.0',
        expectedName: 'good',
        manifestPath: 'packages/good/package.json',
        nameWrong: true,
        versionWrong: true,
      },
      {
        actualName: 'wrong-dir',
        actualVersion: '0.0.0',
        expectedName: 'right-dir',
        manifestPath: 'packages/right-dir/package.json',
        nameWrong: true,
        versionWrong: false,
      },
      {
        actualName: 'only-ver',
        actualVersion: '2.0.0',
        expectedName: 'only-ver',
        manifestPath: 'packages/only-ver/package.json',
        nameWrong: false,
        versionWrong: true,
      },
    ])
    assert.equal(state.logs.fail.length, 1)
    assert.match(state.logs.error[0] ?? '', /1 use an npm SCOPE/)
    assert.match(
      state.logs.error[0] ?? '',
      /2 carry a version other than 0\.0\.0/,
    )
    assert.deepEqual(state.logs.substep, [
      '@acme/bad -> good, 1.0.0 -> 0.0.0  (packages/good/package.json)',
      'wrong-dir -> right-dir  (packages/right-dir/package.json)',
      '2.0.0 -> 0.0.0  (packages/only-ver/package.json)',
    ])

    state.logs = { error: [], fail: [], substep: [] }
    reportPrivateViolations([
      {
        actualName: 'misnamed',
        actualVersion: '0.0.0',
        expectedName: 'actual-dir',
        manifestPath: 'packages/actual-dir/package.json',
        nameWrong: true,
        versionWrong: false,
      },
    ])
    assert.doesNotMatch(state.logs.error[0] ?? '', /use an npm SCOPE/)
    assert.doesNotMatch(state.logs.error[0] ?? '', /carry a version/)
  })

  it('main handles clean repo (normal + --quiet), violations, and --fix', () => {
    writeRepoFile(
      '.config/repo/vowen.json',
      JSON.stringify({ repoName: 'my-repo' }),
    )
    writeRepoFile(
      'package.json',
      JSON.stringify({ name: 'my-repo', private: true, version: '0.0.0' }),
    )
    state.gitSyncResult = { status: 0, stdout: 'package.json\n' }

    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 1)

    state.debugCalls = []
    process.argv = ['node', 'private-packages-are-unpublishable.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 0)

    writeRepoFile(
      'packages/sub/package.json',
      JSON.stringify({ name: '@acme/sub', private: true, version: '1.0.0' }),
    )
    state.gitSyncResult = {
      status: 0,
      stdout: 'package.json\npackages/sub/package.json\n',
    }
    process.argv = ['node', 'private-packages-are-unpublishable.mts']
    assert.equal(main(), 1)
    assert.equal(state.logs.fail.length, 1)

    process.argv = ['node', 'private-packages-are-unpublishable.mts', '--fix']
    assert.equal(main(), 0)
    const fixed = JSON.parse(
      readFileSync(
        path.join(tempRepoRoot, 'packages/sub/package.json'),
        'utf8',
      ),
    ) as Record<string, unknown>
    assert.equal(fixed['name'], 'sub')
    assert.equal(fixed['version'], '0.0.0')

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.fn(), 0)
  })
})
