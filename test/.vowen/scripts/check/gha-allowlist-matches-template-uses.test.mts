import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CANONICAL_PATTERNS,
  EXTERNALLY_CONSUMED_PATTERNS,
} from '../../../../packages/ai/catalog/skills/vowen/auditing-gha/canonical-patterns.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-gha-allowlist-suite-'),
)

interface MockState {
  fails: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.ghaAllowlist')
const mockState: MockState = {
  fails: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/gha-allowlist-matches-template-uses.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gha-allowlist-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gha-allowlist-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gha-allowlist-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gha-allowlist-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gha-allowlist-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.ghaAllowlist')].repoRoot`,
      }
    }
    if (url === 'mock:gha-allowlist-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghaAllowlist')]
          export function getScriptLogger() {
            return {
              info: () => {},
              log: () => {},
              warn: () => {},
              error: () => {},
              fail: message => state.fails.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:gha-allowlist-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gha-allowlist-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghaAllowlist')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  extractUses,
  findDeadEntries,
  findUncoveredUses,
  isAllowlistGoverned,
  listTemplateSurface,
  patternMatchesSpec,
  runCheck,
} =
  await import('../../../../.vowen/scripts/check/gha-allowlist-matches-template-uses.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.fails = []
})

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('gha-allowlist-matches-template-uses', () => {
  it('extractUses parses quoted, unquoted, list-item, and commented uses lines', () => {
    const yaml = [
      '  # uses: commented/out@v1',
      'steps:',
      '  - uses: actions/checkout@v4 # trailing comment',
      '    uses: "actions/setup-node@v4"',
      "  - uses: 'actions/cache@v4'",
      "  - uses: 'actions/unclosed@v1",
      '  - uses: ""',
      '  - run: echo hello',
    ].join('\n')

    assert.deepEqual(extractUses(yaml), [
      'actions/checkout@v4',
      'actions/setup-node@v4',
      'actions/cache@v4',
      'actions/unclosed@v1',
    ])
  })

  it('isAllowlistGoverned exempts local ./ and docker:// specs and checks owner/repo shape', () => {
    assert.equal(isAllowlistGoverned('./.github/actions/local'), false)
    assert.equal(isAllowlistGoverned('docker://alpine:3.19'), false)
    assert.equal(isAllowlistGoverned('invalid-spec'), false)
    assert.equal(isAllowlistGoverned('actions/checkout@v4'), true)
    assert.equal(isAllowlistGoverned('github/codeql-action/init@sha123'), true)
    assert.equal(isAllowlistGoverned('owner/repo'), true)
  })

  it('patternMatchesSpec matches wildcards case-insensitively and escapes regex metacharacters', () => {
    assert.equal(
      patternMatchesSpec('actions/setup-node@*', 'Actions/Setup-Node@v4'),
      true,
    )
    assert.equal(
      patternMatchesSpec('owner/repo.v1+test@*', 'owner/repo.v1+test@v2'),
      true,
    )
    assert.equal(
      patternMatchesSpec('owner/repo.v1+test@*', 'owner/repoXv1+test@v2'),
      false,
    )
  })

  it('findUncoveredUses returns sorted unique uncovered governed specs', () => {
    const specs = [
      './local/action',
      'docker://busybox',
      'actions/setup-node@v4',
      'zeta/action@v1',
      'alpha/action@v1',
      'zeta/action@v1',
    ]
    assert.deepEqual(findUncoveredUses(specs, ['actions/setup-node@*']), [
      'alpha/action@v1',
      'zeta/action@v1',
    ])
  })

  it('findDeadEntries flags dead patterns and stale external declarations', () => {
    const patterns = ['used/action@*', 'dead/action@*', 'ext/only@*']
    const specs = ['./local/action', 'used/action@v1', 'now-used/ext@v1']
    const external = {
      'ext/only@*': 'org/repo .github/workflows/ci.yml',
      'now-used/ext@*': 'org/repo .github/workflows/ci.yml',
      'removed/pattern@*': 'org/repo .github/workflows/old.yml',
    }
    const patternsWithNowUsed = [...patterns, 'now-used/ext@*']

    assert.deepEqual(findDeadEntries(patternsWithNowUsed, specs, external), {
      dead: ['dead/action@*'],
      staleExternal: ['now-used/ext@*', 'removed/pattern@*'],
    })
  })

  it('listTemplateSurface separates base coverage files from all template reference files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gha-surface-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(listTemplateSurface(dir), { coverage: [], reference: [] })

    const baseWf = path.join(dir, 'template/base/.github/workflows/ci.yml')
    const baseLock = path.join(
      dir,
      'template/base/.github/workflows/weekly.lock.yml',
    )
    const baseActionYml = path.join(
      dir,
      'template/base/.github/actions/my-act/action.yml',
    )
    const baseActionYaml = path.join(
      dir,
      'template/base/.github/actions/other-act/action.yaml',
    )
    const baseActionHelper = path.join(
      dir,
      'template/base/.github/actions/my-act/helper.yml',
    )
    const baseReadme = path.join(dir, 'template/base/README.md')
    const presetWf = path.join(
      dir,
      'template/presets/rust/.github/workflows/rust.yml',
    )

    for (const file of [
      baseWf,
      baseLock,
      baseActionYml,
      baseActionYaml,
      baseActionHelper,
      baseReadme,
      presetWf,
    ]) {
      writeFile(file, 'name: test\n')
    }

    const surface = listTemplateSurface(dir)
    assert.deepEqual(
      surface.coverage,
      [baseActionYml, baseActionYaml, baseWf, baseLock].toSorted(),
    )
    assert.deepEqual(
      surface.reference,
      [baseActionYml, baseActionYaml, baseWf, baseLock, presetWf].toSorted(),
    )
  })

  it('runCheck returns 0 for empty surface and compliant templates, and 1 for all violation types', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gha-check-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    // Member repo with no template/base -> 0
    assert.equal(runCheck(dir, ['unused/pattern@*'], {}), 0)
    assert.deepEqual(mockState.fails, [])

    // Compliant template tree
    writeFile(
      path.join(dir, 'template/base/.github/workflows/ci.yml'),
      'steps:\n  - uses: actions/attest-build-provenance@v1\n',
    )
    writeFile(
      path.join(dir, 'template/presets/rust/.github/workflows/rust.yml'),
      'steps:\n  - uses: depot/setup-action@v1\n',
    )
    assert.equal(
      runCheck(
        dir,
        [
          'actions/attest-build-provenance@*',
          'depot/setup-action@*',
          'ext/only@*',
        ],
        { 'ext/only@*': 'org/repo .github/workflows/ext.yml' },
      ),
      0,
    )
    assert.deepEqual(mockState.fails, [])

    // Violations: uncovered in base, dead canonical pattern, stale external
    writeFile(
      path.join(dir, 'template/base/.github/workflows/ci.yml'),
      'steps:\n  - uses: uncovered/action@v1\n  - uses: now-local/ext@v1\n',
    )
    assert.equal(
      runCheck(dir, ['dead/pattern@*', 'now-local/ext@*'], {
        'now-local/ext@*': 'org/repo .github/workflows/x.yml',
        'nonexistent/ext@*': 'org/repo .github/workflows/y.yml',
      }),
      1,
    )
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /uncovered\/action@v1/)
    assert.match(mockState.fails[0]!, /dead\/pattern@\*.*no consumer/)
    assert.match(mockState.fails[0]!, /now-local\/ext@\*.*stale/)
    assert.match(mockState.fails[0]!, /nonexistent\/ext@\*.*stale/)
  })

  it('runMain entrypoint invokes runCheck(REPO_ROOT) with canonical defaults', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // Populate tmpMainRepo so every non-external canonical pattern is referenced
    const nonExternal = CANONICAL_PATTERNS.filter(
      p => !(p in EXTERNALLY_CONSUMED_PATTERNS),
    )
    const lines = nonExternal.map(p => `  - uses: ${p.replace('*', 'v1')}`)
    writeFile(
      path.join(tmpMainRepo, 'template/base/.github/workflows/all.yml'),
      ['steps:', ...lines].join('\n'),
    )

    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.fails, [])
  })
})
