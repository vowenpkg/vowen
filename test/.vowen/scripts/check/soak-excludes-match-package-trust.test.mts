import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  isMain: boolean
  logs: {
    error: string[]
    fail: string[]
    groupCalls: number
    groupEndCalls: number
    log: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void> | void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.soakExcludesMatchPackageTrust')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-soak-excludes-trust-'),
)

const state: MockState = {
  isMain: true,
  logs: {
    error: [],
    fail: [],
    groupCalls: 0,
    groupEndCalls: 0,
    log: [],
  },
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/soak-excludes-match-package-trust.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?soak-excludes-trust-mock=1'
const MOCKED_URLS = new Set([
  SCRIPT_OUTPUT_URL,
  PATHS_URL,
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
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakExcludesMatchPackageTrust')]
          const logger = {
            log: msg => s.logs.log.push(String(msg)),
            fail: msg => s.logs.fail.push(String(msg)),
            error: msg => s.logs.error.push(String(msg)),
            group: () => { s.logs.groupCalls += 1 },
            groupEnd: () => { s.logs.groupEndCalls += 1 },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakExcludesMatchPackageTrust')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakExcludesMatchPackageTrust')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakExcludesMatchPackageTrust')]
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
  describeMismatch,
  findTrustMismatches,
  main,
  parseExcludeEntries,
  splitEntry,
} =
  await import('../../../../.vowen/scripts/check/soak-excludes-match-package-trust.mts')

const WORKSPACE_PATH = path.join(tempRoot, 'pnpm-workspace.yaml')

function resetState(): void {
  rmSync(WORKSPACE_PATH, { force: true })
  state.logs.error.length = 0
  state.logs.fail.length = 0
  state.logs.groupCalls = 0
  state.logs.groupEndCalls = 0
  state.logs.log.length = 0
  process.exitCode = undefined
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('soak-excludes-match-package-trust', () => {
  afterEach(() => {
    resetState()
  })

  it('parseExcludeEntries extracts only entries inside minimumReleaseAgeExclude', () => {
    const yaml = [
      'packages:',
      "  - 'packages/*'",
      'minimumReleaseAgeExclude:',
      '  # comment inside block',
      '',
      "  - '@stuie/*'",
      '  - "some-tool@0.18.1"',
      '  - socket',
      'catalog:',
      '  - ignored-after-section',
    ].join('\r\n')

    const parsed = parseExcludeEntries(yaml)
    assert.deepEqual(
      [...parsed.entries()],
      [
        ['@stuie/*', 6],
        ['some-tool@0.18.1', 7],
        ['socket', 8],
      ],
    )
  })

  it('splitEntry splits versioned and versionless package entries', () => {
    assert.deepEqual(splitEntry('socket'), {
      name: 'socket',
      version: undefined,
    })
    assert.deepEqual(splitEntry('@stuie/*'), {
      name: '@stuie/*',
      version: undefined,
    })
    assert.deepEqual(splitEntry('@stuie/cli'), {
      name: '@stuie/cli',
      version: undefined,
    })
    assert.deepEqual(splitEntry('some-tool@0.18.1'), {
      name: 'some-tool',
      version: '0.18.1',
    })
    assert.deepEqual(splitEntry('@other/pkg@1.2.3'), {
      name: '@other/pkg',
      version: '1.2.3',
    })
    assert.deepEqual(splitEntry('trailing@'), {
      name: 'trailing@',
      version: undefined,
    })
    assert.deepEqual(splitEntry('pkg@scope/name'), {
      name: 'pkg@scope/name',
      version: undefined,
    })
  })

  it('findTrustMismatches and describeMismatch report publisher shape violations sorted by line', () => {
    const entries = new Map<string, number>([
      ['@stuie/*', 2],
      ['some-tool@0.18.1', 3],
      ['socket@1.0.0', 10],
      ['unvetted-pkg', 5],
      ['@other/pkg@2.0.0', 11],
    ])

    const mismatches = findTrustMismatches(entries)
    assert.deepEqual(mismatches, [
      {
        entry: 'unvetted-pkg',
        line: 5,
        reason: 'third-party-needs-version',
      },
      {
        entry: 'socket@1.0.0',
        line: 10,
        reason: 'socket-should-be-versionless',
      },
    ])

    assert.match(
      describeMismatch(mismatches[0]!),
      /pnpm-workspace\.yaml:5 'unvetted-pkg' is third-party and versionless/,
    )
    assert.match(
      describeMismatch(mismatches[1]!),
      /pnpm-workspace\.yaml:10 'socket@1\.0\.0' is vowen-published and version-pinned/,
    )
  })

  it('main handles missing workspace file, mismatches, clean output, and --quiet mode', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.match(state.runMainCalls[0]!.meta.describe, /versionless only/)

    // 1. Missing pnpm-workspace.yaml -> returns cleanly without logging.
    await state.runMainCalls[0]!.fn()
    assert.equal(state.logs.log.length, 0)
    assert.equal(state.logs.fail.length, 0)
    assert.equal(process.exitCode, undefined)

    // 2. Clean workspace -> logs summary unless --quiet.
    writeFileSync(
      WORKSPACE_PATH,
      [
        'minimumReleaseAgeExclude:',
        "  - '@stuie/*'",
        "  - 'third-party@1.2.3'",
        '',
      ].join('\n'),
      'utf8',
    )

    const savedArgv = process.argv
    try {
      process.argv = ['node', 'script.mts']
      await main()
      assert.equal(state.logs.log.length, 1)
      assert.match(state.logs.log[0]!, /ok — 2 exclusion\(s\)/)
      assert.equal(process.exitCode, undefined)

      // 3. Clean workspace with --quiet -> silent.
      resetState()
      writeFileSync(
        WORKSPACE_PATH,
        ['minimumReleaseAgeExclude:', "  - 'socket'", ''].join('\n'),
        'utf8',
      )
      process.argv = ['node', 'script.mts', '--quiet']
      await main()
      assert.equal(state.logs.log.length, 0)
      assert.equal(process.exitCode, undefined)

      // 4. Mismatches -> logs fail, group, per-mismatch errors, and sets exitCode = 1.
      resetState()
      writeFileSync(
        WORKSPACE_PATH,
        [
          'minimumReleaseAgeExclude:',
          "  - 'unvetted-pkg'",
          "  - 'socket@1.0.0'",
          '',
        ].join('\n'),
        'utf8',
      )
      process.argv = ['node', 'script.mts']
      await main()
      assert.equal(state.logs.fail.length, 1)
      assert.match(state.logs.fail[0]!, /2 exclusion\(s\)/)
      assert.equal(state.logs.groupCalls, 1)
      assert.equal(state.logs.groupEndCalls, 1)
      assert.equal(state.logs.error.length, 3)
      assert.match(state.logs.error[0]!, /unvetted-pkg/)
      assert.match(state.logs.error[1]!, /socket@1\.0\.0/)
      assert.match(state.logs.error[2]!, /Versionless means vowen-published/)
      assert.equal(process.exitCode, 1)
    } finally {
      process.argv = savedArgv
    }
  })
})
