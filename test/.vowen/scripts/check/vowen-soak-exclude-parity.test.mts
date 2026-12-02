import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { VOWEN_PACKAGE_PATTERNS } from '../../../../.vowen/scripts/constants/vowen-scopes.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SoakParityMockState {
  fails: string[]
  fetchPackagePublishDate: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  manifestAnnotations: Record<
    string,
    | { published?: string | undefined; removable?: string | undefined }
    | undefined
  >
  manifestExpected: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vowen-soak-exclude-parity.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href

const tempDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-soak-exclude-parity-'),
)
const workspaceYamlPath = path.join(tempDir, 'pnpm-workspace.yaml')
const manifestPath = path.join(tempDir, 'scripts/repo/commit-sync/manifest.mts')

const mockState: SoakParityMockState = {
  fails: [],
  fetchPackagePublishDate: async () => undefined,
  manifestAnnotations: {},
  manifestExpected: [],
  repoRoot: tempDir,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:soak-parity-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)}
          const state = globalThis[Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:soak-parity-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.fails.push(String(msg)),
              fail: msg => state.fails.push(String(msg)),
              info: () => {},
              log: () => {},
              warn: msg => state.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:soak-parity-publish-date') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')]
          export function fetchPackagePublishDate(name, version) {
            return state.fetchPackagePublishDate(name, version)
          }
        `,
      }
    }
    if (url === 'mock:soak-parity-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:soak-parity-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:soak-parity-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:soak-parity-script-output' }
      }
      if (specifier === '../registry-publish-date.mts') {
        return { shortCircuit: true, url: 'mock:soak-parity-publish-date' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:soak-parity-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:soak-parity-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  diffSoakExclude,
  expiredExpectedPins,
  main,
  mismatchedPublishDates,
  missingVowenPatterns,
  parseSoakExcludeBlock,
} =
  await import('../../../../.vowen/scripts/check/vowen-soak-exclude-parity.mts')

const originalExitCode = process.exitCode

function writeTempManifest(
  expected: readonly string[],
  annotations: Record<
    string,
    | { published?: string | undefined; removable?: string | undefined }
    | undefined
  > = {},
): void {
  mockState.manifestExpected.splice(0, Infinity, ...expected)
  for (const key of Object.keys(mockState.manifestAnnotations)) {
    delete mockState.manifestAnnotations[key]
  }
  Object.assign(mockState.manifestAnnotations, annotations)
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(
    manifestPath,
    [
      "const state = globalThis[Symbol.for('vowen.test.vowenSoakExcludeParity.mocks')]",
      'export const EXPECTED_RELEASE_AGE_EXCLUDE = state.manifestExpected',
      'export const RELEASE_AGE_EXCLUDE_ANNOTATIONS = state.manifestAnnotations',
      '',
    ].join('\n'),
  )
}

function writeTempWorkspaceYaml(entries: readonly string[]): void {
  const lines = [
    'minimumReleaseAgeExclude:',
    ...entries.map(entry => `  - '${entry}'`),
    '',
  ]
  writeFileSync(workspaceYamlPath, lines.join('\n'))
}

afterEach(() => {
  mockState.fails.length = 0
  mockState.fetchPackagePublishDate = async () => undefined
  mockState.manifestExpected.length = 0
  for (const key of Object.keys(mockState.manifestAnnotations)) {
    delete mockState.manifestAnnotations[key]
  }
  process.exitCode = originalExitCode
  rmSync(workspaceYamlPath, { force: true })
  rmSync(manifestPath, { force: true })
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('vowen-soak-exclude-parity', () => {
  it('registers runMain when loaded as main module and invokes main()', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /soak-exclude/)

    process.exitCode = 0
    await call.fn()
    assert.equal(process.exitCode, 0)
  })

  it('parseSoakExcludeBlock parses quotes, inline comments, CRLF, and block boundaries', () => {
    assert.deepEqual(parseSoakExcludeBlock('packages:\n  - packages/*\n'), [])

    const yaml = [
      'packages:',
      '  - packages/*',
      'minimumReleaseAgeExclude:   ',
      '  # leading comment line',
      "  - '@stuie/*'",
      '  - "socket"',
      '  - lodash # inline comment',
      "  - 'foo@1.2.3'   # another comment",
      '',
      '  - should-not-be-read',
    ].join('\r\n')
    assert.deepEqual(parseSoakExcludeBlock(yaml), [
      '@stuie/*',
      'socket',
      'lodash',
      'foo@1.2.3',
    ])

    const followedByKey = [
      'minimumReleaseAgeExclude:',
      "  - 'alpha@1.0.0'",
      'catalog:',
      "  bar: '1.0.0'",
    ].join('\n')
    assert.deepEqual(parseSoakExcludeBlock(followedByKey), ['alpha@1.0.0'])
  })

  it('missingVowenPatterns reports canonical patterns absent from workspace block', () => {
    assert.deepEqual(missingVowenPatterns([...VOWEN_PACKAGE_PATTERNS, 'x']), [])

    const subset = VOWEN_PACKAGE_PATTERNS.filter(
      p => p !== 'socket' && p !== '@ultrathink/*',
    )
    assert.deepEqual(missingVowenPatterns(subset), ['@ultrathink/*', 'socket'])
  })

  it('diffSoakExclude covers exact matches, globs, and bare-to-pinned upgrades', () => {
    const canonical = [
      '@vowen/*',
      'pkg.name.*',
      'rolldown@1.0.3',
      '@scope/tool@2.0.0',
      'bare-only',
    ]
    const vowen = [
      'bare-only',
      '@vowen/cli',
      'pkg.name.extra',
      'rolldown',
      '@scope/tool',
      'uncovered-bare',
      'uncovered@1.0.0',
    ]
    assert.deepEqual(diffSoakExclude(vowen, canonical), [
      'uncovered-bare',
      'uncovered@1.0.0',
    ])
  })

  it('expiredExpectedPins flags only non-vowen pinned entries strictly before today', () => {
    const expected = [
      '@stuie/*',
      'socket',
      '@scope/bare',
      '@stuie/cli@1.0.0',
      'socket@1.0.0',
      'unannotated@1.0.0',
      'boundary@1.0.0',
      'future@1.0.0',
      'stale@1.0.0',
    ]
    const annotations = {
      'boundary@1.0.0': { removable: '2026-06-10' },
      'future@1.0.0': { removable: '2026-06-11' },
      'stale@1.0.0': { removable: '2026-06-09' },
      'unannotated@1.0.0': {},
    }
    assert.deepEqual(expiredExpectedPins(expected, annotations, '2026-06-10'), [
      'stale@1.0.0',
    ])
  })

  it('mismatchedPublishDates checks still-soaking third-party pins fail-open in parallel', async () => {
    const calls: Array<[string, string]> = []
    const mismatches = await mismatchedPublishDates(
      {
        '@scope/bare': { published: '2026-06-05', removable: '2026-06-12' },
        '@stuie/cli@1.0.0': {
          published: '2026-06-05',
          removable: '2026-06-12',
        },
        'bare-only': { published: '2026-06-05', removable: '2026-06-12' },
        'expired@1.0.0': { published: '2026-06-01', removable: '2026-06-08' },
        'matching@1.0.0': { published: '2026-06-05', removable: '2026-06-12' },
        'missing-published@1.0.0': { removable: '2026-06-12' },
        'offline@1.0.0': { published: '2026-06-05', removable: '2026-06-12' },
        'undefined-entry@1.0.0': undefined,
        'wrong@2.0.0': { published: '2026-06-04', removable: '2026-06-11' },
      },
      '2026-06-10',
      async (name, version) => {
        calls.push([name, version])
        if (name === 'matching') {
          return '2026-06-05'
        }
        if (name === 'wrong') {
          return '2026-06-06'
        }
        return undefined
      },
    )

    assert.deepEqual(calls, [
      ['matching', '1.0.0'],
      ['offline', '1.0.0'],
      ['wrong', '2.0.0'],
    ])
    assert.deepEqual(mismatches, [
      {
        actual: '2026-06-06',
        annotated: '2026-06-04',
        entry: 'wrong@2.0.0',
      },
    ])
  })

  it('main() returns silently when manifest does not exist', async () => {
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.fails.length, 0)
  })

  it('main() fails with exitCode 1 when pnpm-workspace.yaml cannot be read', async () => {
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS])
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /cannot read:/)
  })

  it('main() fails when EXPECTED_RELEASE_AGE_EXCLUDE has a stale soak-pin', async () => {
    writeTempWorkspaceYaml([...VOWEN_PACKAGE_PATTERNS, 'stale-pkg@1.0.0'])
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS, 'stale-pkg@1.0.0'], {
      'stale-pkg@1.0.0': {
        published: '2020-01-01',
        removable: '2020-01-08',
      },
    })
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /Stale soak-pin\(s\)/)
    assert.match(mockState.fails[0]!, /stale-pkg@1\.0\.0/)
  })

  it('main() fails when a soaking pin publish date disagrees with the registry', async () => {
    writeTempWorkspaceYaml([...VOWEN_PACKAGE_PATTERNS, 'bad-date@1.0.0'])
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS, 'bad-date@1.0.0'], {
      'bad-date@1.0.0': {
        published: '2099-12-24',
        removable: '2099-12-31',
      },
    })
    mockState.fetchPackagePublishDate = async () => '2099-12-20'

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /disagrees with the registry/)
    assert.match(
      mockState.fails[0]!,
      /bad-date@1\.0\.0: annotated 2099-12-24, registry 2099-12-20/,
    )
  })

  it('main() fails when a vowen-owned pattern is missing from pnpm-workspace.yaml', async () => {
    const trimmed = VOWEN_PACKAGE_PATTERNS.filter(p => p !== 'socket')
    writeTempWorkspaceYaml(trimmed)
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS])

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /vowen-owned soak-bypass pattern\(s\)/)
    assert.match(mockState.fails[0]!, /'socket'/)
  })

  it('main() fails when pnpm-workspace.yaml has an entry missing from EXPECTED_RELEASE_AGE_EXCLUDE', async () => {
    writeTempWorkspaceYaml([...VOWEN_PACKAGE_PATTERNS, 'extra-pin@1.0.0'])
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS])

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /missing from `EXPECTED_RELEASE_AGE_EXCLUDE`/,
    )
    assert.match(mockState.fails[0]!, /'extra-pin@1\.0\.0'/)
  })

  it('main() passes cleanly when workspace and manifest are in parity', async () => {
    writeTempWorkspaceYaml([...VOWEN_PACKAGE_PATTERNS, 'fresh-pin@1.0.0'])
    writeTempManifest([...VOWEN_PACKAGE_PATTERNS, 'fresh-pin@1.0.0'], {
      'fresh-pin@1.0.0': {
        published: '2099-12-24',
        removable: '2099-12-31',
      },
    })
    mockState.fetchPackagePublishDate = async () => '2099-12-24'

    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.fails.length, 0)
  })
})
