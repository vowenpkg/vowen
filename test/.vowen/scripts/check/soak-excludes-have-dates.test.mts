import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SoakCheckMockState {
  runMainCalls: Array<{ fn: () => Promise<void> | void; meta: ScriptMeta }>
  stderr: string[]
  stdout: string[]
  workspaceYamlPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.soakExcludesHaveDates.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/soak-excludes-have-dates.mts'),
).href
const EXT_TOOLS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/soak-excludes-have-dates/external-tools.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SHARED_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'external-tools/_shared.mts'),
).href
const SOAK_BYPASS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'soak/bypass.mts'),
).href

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-check-'))
const workspaceYamlPath = path.join(tempDir, 'pnpm-workspace.yaml')

const mockState: SoakCheckMockState = {
  runMainCalls: [],
  stderr: [],
  stdout: [],
  workspaceYamlPath,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:soak-check-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)}
          const state = globalThis[Symbol.for('vowen.test.soakExcludesHaveDates.mocks')]
          export const PNPM_WORKSPACE_YAML = state.workspaceYamlPath
        `,
      }
    }
    if (url === 'mock:soak-check-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.soakExcludesHaveDates.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.stderr.push(String(msg)),
              fail: msg => state.stderr.push(String(msg)),
              info: msg => state.stdout.push(String(msg)),
              log: msg => state.stdout.push(String(msg)),
              warn: msg => state.stderr.push(String(msg)),
              write: msg => state.stdout.push(String(msg)),
            }
          }
          export function writeScriptStderr(chunk) {
            state.stderr.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === 'mock:soak-check-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:soak-check-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.soakExcludesHaveDates.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:soak-check-ext-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { relPath } from ${JSON.stringify(SHARED_URL)}
          export function resolveManifestPaths() { return [] }
        `,
      }
    }
    if (url === 'mock:soak-check-publish-date') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export async function fetchPackagePublishDate() { return undefined }`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-run' }
      }
    }
    if (context.parentURL === EXT_TOOLS_URL) {
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-script-output' }
      }
      if (specifier === '../../external-tools/_shared.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-ext-shared' }
      }
      if (specifier === '../../registry-publish-date.mts') {
        return { shortCircuit: true, url: 'mock:soak-check-publish-date' }
      }
      if (specifier === '../../soak-bypass.mts') {
        return { shortCircuit: true, url: SOAK_BYPASS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  classifySoakEntryLine,
  entryNameFromBullet,
  isSoakPinExempt,
  main,
  removeStaleEntries,
  scan,
} =
  await import('../../../../.vowen/scripts/check/soak-excludes-have-dates.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.stderr.length = 0
  mockState.stdout.length = 0
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
  rmSync(workspaceYamlPath, { force: true })
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('soak-excludes-have-dates', () => {
  it('registers runMain when loaded as main module and runs main callback cleanly', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    process.exitCode = 99
    await mockState.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 0)
  })

  it('isSoakPinExempt exempts workspace paths, vowen scopes, and exact vowen names only', () => {
    assert.equal(isSoakPinExempt('packages/*'), true)
    assert.equal(isSoakPinExempt('.claude/hooks/**'), true)
    assert.equal(isSoakPinExempt('.config/oxlint-plugin/**'), true)
    assert.equal(isSoakPinExempt('template/packages/*'), true)

    assert.equal(isSoakPinExempt('@stuie/*'), true)
    assert.equal(isSoakPinExempt('@abitious/*'), true)
    assert.equal(isSoakPinExempt('@third-party/*'), false)

    assert.equal(isSoakPinExempt('socket-*'), false)
    assert.equal(isSoakPinExempt('socket'), true)
    assert.equal(isSoakPinExempt('sdxgen'), true)
    assert.equal(isSoakPinExempt('lodash'), false)
  })

  it('entryNameFromBullet parses bullet names and falls back to <unknown>', () => {
    assert.equal(entryNameFromBullet("  - 'pkg@1.2.3'"), 'pkg@1.2.3')
    assert.equal(entryNameFromBullet('  - "lodash"'), 'lodash')
    assert.equal(entryNameFromBullet('# not a bullet'), '<unknown>')
  })

  it('classifySoakEntryLine handles unpinned, missing, valid, and stale bullets', () => {
    assert.equal(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: "  - '@stuie/*'",
        lineNumber: 3,
        prevLine: '',
        todayISO: '2026-06-01',
      }),
      undefined,
    )

    assert.deepEqual(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: "  - '@third-party/*'",
        lineNumber: 4,
        prevLine: '',
        todayISO: '2026-06-01',
      }),
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'unpinned',
        line: 4,
        name: '@third-party/*',
        version: '<none>',
      },
    )

    assert.deepEqual(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: "  - 'lodash'",
        lineNumber: 5,
        prevLine: '',
        todayISO: '2026-06-01',
      }),
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'unpinned',
        line: 5,
        name: 'lodash',
        version: '<none>',
      },
    )

    assert.equal(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: '  # comment',
        lineNumber: 6,
        prevLine: '',
        todayISO: '2026-06-01',
      }),
      undefined,
    )

    assert.deepEqual(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: "  - '@scope/pkg@1.2.3'",
        lineNumber: 7,
        prevLine: '  # missing date',
        todayISO: '2026-06-01',
      }),
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'missing',
        line: 7,
        name: '@scope/pkg',
        version: '1.2.3',
      },
    )

    assert.equal(
      classifySoakEntryLine({
        block: 'minimumReleaseAgeExclude',
        line: "  - 'pkg@1.0.0'",
        lineNumber: 8,
        prevLine: '  # published: 2026-05-25 | removable: 2026-06-01',
        todayISO: '2026-06-01',
      }),
      undefined,
    )

    assert.deepEqual(
      classifySoakEntryLine({
        block: 'trustPolicyExclude',
        line: "  - 'pkg@1.0.0'",
        lineNumber: 9,
        prevLine: '  # published: 2026-05-01 | removable: 2026-05-08',
        todayISO: '2026-06-01',
      }),
      {
        block: 'trustPolicyExclude',
        kind: 'stale',
        line: 9,
        name: 'pkg',
        removable: '2026-05-08',
        version: '1.0.0',
      },
    )
  })

  it('scan respects block boundaries, allow markers, and both exclude blocks', () => {
    const yaml = [
      'packages:',
      "  - 'ignored-before-block'",
      'minimumReleaseAgeExclude:',
      '  # published: 2026-05-28 | removable: 2026-06-04',
      "  - 'active@1.0.0'",
      "  - 'allowed-missing@1.0.0' # oxlint-disable-next-line vowen/soak-exclude-has-date",
      "  - 'missing-soak@2.0.0'",
      '  # published: 2026-05-01 | removable: 2026-05-08',
      "  - 'stale-soak@3.0.0'",
      "  - 'bare-pkg'",
      'catalog:',
      "  - 'outside-block@1.0.0'",
      'trustPolicyExclude:',
      '  # published: 2026-05-01 | removable: 2026-05-08',
      "  - 'stale-trust@4.0.0'",
    ].join('\r\n')

    const findings = scan(yaml, '2026-06-01')
    assert.deepEqual(findings, [
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'missing',
        line: 7,
        name: 'missing-soak',
        version: '2.0.0',
      },
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'stale',
        line: 9,
        name: 'stale-soak',
        removable: '2026-05-08',
        version: '3.0.0',
      },
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'unpinned',
        line: 10,
        name: 'bare-pkg',
        version: '<none>',
      },
      {
        block: 'trustPolicyExclude',
        kind: 'stale',
        line: 15,
        name: 'stale-trust',
        removable: '2026-05-08',
        version: '4.0.0',
      },
    ])
  })

  it('removeStaleEntries removes bullets and optional annotations bottom-up', () => {
    const unchanged = 'minimumReleaseAgeExclude:\n'
    assert.equal(removeStaleEntries(unchanged, []), unchanged)

    const content = [
      'minimumReleaseAgeExclude:',
      "  - 'no-annotation@1.0.0'",
      '  # published: 2026-05-01 | removable: 2026-05-08',
      "  - 'first@1.0.0'",
      '  # published: 2099-01-01 | removable: 2099-01-08',
      "  - 'keep@2.0.0'",
      '  # published: 2026-05-02 | removable: 2026-05-09',
      "  - 'second@3.0.0'",
    ].join('\n')

    const updated = removeStaleEntries(content, [
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'stale',
        line: 2,
        name: 'no-annotation',
        removable: '2026-05-01',
        version: '1.0.0',
      },
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'stale',
        line: 4,
        name: 'first',
        removable: '2026-05-08',
        version: '1.0.0',
      },
      {
        block: 'minimumReleaseAgeExclude',
        kind: 'stale',
        line: 8,
        name: 'second',
        removable: '2026-05-09',
        version: '3.0.0',
      },
    ])

    assert.equal(
      updated,
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2099-01-01 | removable: 2099-01-08',
        "  - 'keep@2.0.0'",
      ].join('\n'),
    )
  })

  it('main exits 0 cleanly when workspace yaml is absent or clean', async () => {
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)

    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        "  - '@stuie/*'",
        '  # published: 2099-01-01 | removable: 2099-01-08',
        "  - 'ok@1.0.0'",
        'trustPolicyExclude:',
        "  - 'waived@1.0.0'",
      ].join('\n'),
    )
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.stderr.length, 0)
    assert.equal(mockState.stdout.length, 0)
  })

  it('main reports stale soak and trust entries (singular and plural) without --fix', async () => {
    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale-soak@1.0.0'",
        'trustPolicyExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale-trust@1.0.0'",
      ].join('\n'),
    )

    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)
    const singularErr = mockState.stderr.join('')
    assert.match(singularErr, /1 stale soak-bypass entry/)
    assert.match(singularErr, /1 stale trust-policy waiver \(/)

    mockState.stderr.length = 0
    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale-soak-1@1.0.0'",
        '  # published: 2020-01-02 | removable: 2020-01-09',
        "  - 'stale-soak-2@1.0.0'",
        'trustPolicyExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale-trust-1@1.0.0'",
        '  # published: 2020-01-02 | removable: 2020-01-09',
        "  - 'stale-trust-2@1.0.0'",
      ].join('\n'),
    )

    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)
    const pluralErr = mockState.stderr.join('')
    assert.match(pluralErr, /2 stale soak-bypass entries/)
    assert.match(pluralErr, /2 stale trust-policy waivers/)
  })

  it('main promotes stale soak entries when --fix is passed (singular and plural)', async () => {
    process.argv = ['node', 'check.mts', '--fix']
    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale@1.0.0'",
        '  # published: 2099-01-01 | removable: 2099-01-08',
        "  - 'keep@2.0.0'",
      ].join('\n'),
    )

    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)
    assert.match(mockState.stdout.join(''), /promoted 1 soaked entry/)
    assert.equal(
      readFileSync(workspaceYamlPath, 'utf8'),
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2099-01-01 | removable: 2099-01-08',
        "  - 'keep@2.0.0'",
      ].join('\n'),
    )

    mockState.stdout.length = 0
    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2020-01-01 | removable: 2020-01-08',
        "  - 'stale-a@1.0.0'",
        '  # published: 2020-01-02 | removable: 2020-01-09',
        "  - 'stale-b@1.0.0'",
      ].join('\n'),
    )

    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 0)
    assert.match(mockState.stdout.join(''), /promoted 2 soaked entries/)
    assert.equal(
      readFileSync(workspaceYamlPath, 'utf8'),
      'minimumReleaseAgeExclude:',
    )
  })

  it('main fails with exit code 1 on missing annotations, unpinned entries, or external tool defects', async () => {
    writeFileSync(
      workspaceYamlPath,
      ['minimumReleaseAgeExclude:', "  - 'missing@1.0.0'"].join('\n'),
    )
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 1)
    assert.match(mockState.stderr.join(''), /1 missing soak-bypass annotation:/)

    mockState.stderr.length = 0
    writeFileSync(
      workspaceYamlPath,
      [
        'minimumReleaseAgeExclude:',
        "  - 'missing-1@1.0.0'",
        "  - 'missing-2@1.0.0'",
      ].join('\n'),
    )
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.stderr.join(''),
      /2 missing soak-bypass annotations:/,
    )

    mockState.stderr.length = 0
    writeFileSync(
      workspaceYamlPath,
      ['minimumReleaseAgeExclude:', "  - 'bare-one'"].join('\n'),
    )
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.stderr.join(''),
      /1 unpinned third-party soak-exclude entry/,
    )

    mockState.stderr.length = 0
    writeFileSync(
      workspaceYamlPath,
      ['minimumReleaseAgeExclude:', "  - 'bare-one'", "  - 'bare-two'"].join(
        '\n',
      ),
    )
    await main({ externalToolManifestPaths: [] })
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.stderr.join(''),
      /2 unpinned third-party soak-exclude entries/,
    )

    mockState.stderr.length = 0
    writeFileSync(workspaceYamlPath, 'minimumReleaseAgeExclude:\n')
    const extPath = path.join(tempDir, 'external-tools.json')
    writeFileSync(
      extPath,
      JSON.stringify({
        tools: {
          bad: {
            repository: 'npm:bad',
            soakBypass: { version: '0.1.0' },
            version: '1.0.0',
          },
        },
      }),
    )
    await main({
      externalToolManifestPaths: [extPath],
      fetchPublishDate: async () => undefined,
    })
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.stderr.join(''),
      /1 malformed external-tools soakBypass/,
    )
  })
})
