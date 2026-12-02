import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-env-action-'),
)

const MOCK_KEY = Symbol.for('vowen.test.workflowEnvIsActionSupplied')
const mockState = {
  fails: [] as string[],
  logs: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
  trackedFiles: null as string[] | null,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:weias-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvIsActionSupplied')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:weias-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvIsActionSupplied')]
          export function getDefaultLogger() {
            return {
              log: message => state.logs.push(String(message)),
              fail: message => state.fails.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:weias-tracked') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvIsActionSupplied')]
          export async function collectTrackedFiles() {
            return state.trackedFiles ?? []
          }
        `,
      }
    }
    if (url === 'mock:weias-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:weias-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowEnvIsActionSupplied')]
          export function isJsonRequested(argv) {
            return argv.includes('--json')
          }
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/workflow-env-is-action-supplied.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:weias-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:weias-utils' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:weias-tracked' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:weias-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:weias-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  VOWEN_ENV_JSON_REL,
  everyJobRunsSetup,
  findKnobKeys,
  formatFailure,
  isWorkflowPath,
  main,
  readKnobNames,
  scanRepo,
} =
  await import('../../../../.vowen/scripts/check/workflow-env-is-action-supplied.mts')

function writeKnobList(
  repoRoot: string,
  payload: unknown = {
    knobs: [
      { name: 'DO_NOT_TRACK' },
      { name: 'OTEL_SDK_DISABLED' },
      { name: '' },
      { name: 42 },
      null,
    ],
  },
): void {
  const target = path.join(repoRoot, VOWEN_ENV_JSON_REL)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(payload), 'utf8')
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const target = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function resetTmpMainRepo(): void {
  rmSync(path.join(tmpMainRepo, '.github'), { recursive: true, force: true })
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('workflow-env-is-action-supplied', () => {
  beforeEach(() => {
    mockState.fails.length = 0
    mockState.logs.length = 0
    mockState.trackedFiles = []
    resetTmpMainRepo()
  })

  it('registers entrypoint via runMain when isMainModule is true', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'native')
  })

  describe('everyJobRunsSetup', () => {
    it('returns false when there is no jobs section or no jobs', () => {
      assert.equal(everyJobRunsSetup('name: empty\n'), false)
      assert.equal(everyJobRunsSetup('jobs:\n  # comment\n'), false)
    })

    it('returns true when every job runs actions/vowen/setup', () => {
      const yaml = [
        'name: ci',
        'jobs:',
        '  lint:',
        '    steps:',
        '      - uses: ./.github/actions/vowen/setup',
        '  test:',
        '    steps:',
        '      - uses: ./.github/actions/vowen/setup-and-install',
      ].join('\r\n')
      assert.equal(everyJobRunsSetup(yaml), true)
    })

    it('returns false when an earlier or last job omits setup', () => {
      const missingFirst = [
        'jobs:',
        '  plain:',
        '    steps:',
        '      - run: echo ok',
        '  covered:',
        '    steps:',
        '      - uses: ./.github/actions/vowen/setup',
      ].join('\n')
      assert.equal(everyJobRunsSetup(missingFirst), false)

      const missingLast = [
        'jobs:',
        '  covered:',
        '    steps:',
        '      - uses: ./.github/actions/vowen/setup',
        '  plain:',
        '    steps:',
        '      - run: echo ok',
      ].join('\n')
      assert.equal(everyJobRunsSetup(missingLast), false)
    })
  })

  describe('readKnobNames', () => {
    it('reads non-empty string knob names and ignores malformed entries', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-knobs-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      writeKnobList(dir)
      assert.deepEqual(readKnobNames(dir), [
        'DO_NOT_TRACK',
        'OTEL_SDK_DISABLED',
      ])
    })

    it('throws when knobs array is missing, non-array, or empty', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-knobs-bad-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      for (const badPayload of [null, {}, { knobs: 'nope' }, { knobs: [] }]) {
        writeKnobList(dir, badPayload)
        assert.throws(
          () => readKnobNames(dir),
          /no env knob names could be read/,
        )
      }
    })
  })

  describe('findKnobKeys', () => {
    it('detects YAML knob keys while ignoring commented lines', () => {
      const yaml = [
        '# DO_NOT_TRACK: 1',
        'env:',
        '  # OTEL_SDK_DISABLED: true',
        "  DO_NOT_TRACK: '1'",
        '  OTHER_KEY: 1',
        '  OTEL_SDK_DISABLED: true',
      ].join('\r\n')
      assert.deepEqual(
        findKnobKeys(yaml, ['DO_NOT_TRACK', 'OTEL_SDK_DISABLED']),
        [
          { knob: 'DO_NOT_TRACK', line: 4 },
          { knob: 'OTEL_SDK_DISABLED', line: 6 },
        ],
      )
    })
  })

  describe('isWorkflowPath', () => {
    it('normalizes separators before checking .github/workflows/', () => {
      assert.equal(isWorkflowPath('.github/workflows/ci.yml'), true)
      assert.equal(isWorkflowPath('.github\\workflows\\release.yaml'), true)
      assert.equal(
        isWorkflowPath('.github/actions/vowen/setup/action.yml'),
        false,
      )
    })
  })

  describe('scanRepo and formatFailure', () => {
    it('scans workflows, skips non-workflows/unreadable/unsetup files, and reports findings', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-repo-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      writeKnobList(dir)
      writeRepoFile(dir, 'docs/not-a-workflow.yml', 'DO_NOT_TRACK: 1\n')
      writeRepoFile(
        dir,
        '.github/workflows/no-setup.yml',
        [
          'env:',
          '  DO_NOT_TRACK: 1',
          'jobs:',
          '  release:',
          '    steps:',
          '      - run: node release.mjs',
        ].join('\n'),
      )
      writeRepoFile(
        dir,
        '.github/workflows/clean.yml',
        [
          'jobs:',
          '  test:',
          '    steps:',
          '      - uses: ./.github/actions/vowen/setup',
        ].join('\n'),
      )
      writeRepoFile(
        dir,
        '.github/workflows/drift.yaml',
        [
          'env:',
          '  OTEL_SDK_DISABLED: true',
          'jobs:',
          '  test:',
          '    steps:',
          '      - uses: ./.github/actions/vowen/setup',
        ].join('\n'),
      )

      mockState.trackedFiles = [
        'docs/not-a-workflow.yml',
        '.github/workflows/missing.yml',
        '.github/workflows/no-setup.yml',
        '.github/workflows/clean.yml',
        '.github\\workflows\\drift.yaml',
      ]

      const scan = await scanRepo(dir)
      assert.equal(scan.filesScanned, 3)
      assert.equal(scan.enforced, 2)
      assert.equal(scan.knobsGuarded, 2)
      assert.deepEqual(scan.findings, [
        {
          file: '.github/workflows/drift.yaml',
          knob: 'OTEL_SDK_DISABLED',
          line: 2,
        },
      ])

      const message = formatFailure(scan)
      assert.match(message, /1 location\(s\) hand-declare a knob/)
      assert.match(
        message,
        /\.github\/workflows\/drift\.yaml:2\s+OTEL_SDK_DISABLED/,
      )
    })

    it('handles an empty tracked list cleanly', async t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-empty-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      writeKnobList(dir)
      mockState.trackedFiles = []
      const scan = await scanRepo(dir)
      assert.deepEqual(scan, {
        enforced: 0,
        filesScanned: 0,
        findings: [],
        knobsGuarded: 2,
      })
    })
  })

  describe('main', () => {
    it('supports --json output for both passing and failing scans', async () => {
      writeKnobList(tmpMainRepo)
      writeRepoFile(
        tmpMainRepo,
        '.github/workflows/clean.yml',
        'jobs:\n  build:\n    steps:\n      - uses: ./.github/actions/vowen/setup\n',
      )
      mockState.trackedFiles = ['.github/workflows/clean.yml']

      const origArgv = process.argv
      try {
        process.argv = ['node', 'script.mts', '--json']
        assert.equal(await main(), 0)
        assert.equal(mockState.logs.length, 1)
        const passJson = JSON.parse(mockState.logs[0]!) as {
          enforced: number
          findings: unknown[]
        }
        assert.equal(passJson.enforced, 1)
        assert.deepEqual(passJson.findings, [])

        mockState.logs.length = 0
        writeRepoFile(
          tmpMainRepo,
          '.github/workflows/bad.yml',
          'env:\n  DO_NOT_TRACK: 1\njobs:\n  build:\n    steps:\n      - uses: ./.github/actions/vowen/setup\n',
        )
        mockState.trackedFiles = ['.github/workflows/bad.yml']
        assert.equal(await main(), 1)
        const failJson = JSON.parse(mockState.logs[0]!) as {
          findings: Array<{ knob: string }>
        }
        assert.equal(failJson.findings.length, 1)
        assert.equal(failJson.findings[0]!.knob, 'DO_NOT_TRACK')
      } finally {
        process.argv = origArgv
      }
    })

    it('logs failure prose when findings exist and handles --quiet when clean', async t => {
      writeKnobList(tmpMainRepo)
      const origArgv = process.argv
      const origDebug = process.env['SOCKET_DEBUG']
      const infoCalls: unknown[][] = []
      t.mock.method(console, 'info', (...args: unknown[]) => {
        infoCalls.push(args)
      })

      try {
        writeRepoFile(
          tmpMainRepo,
          '.github/workflows/bad.yml',
          'env:\n  DO_NOT_TRACK: 1\njobs:\n  build:\n    steps:\n      - uses: ./.github/actions/vowen/setup\n',
        )
        mockState.trackedFiles = ['.github/workflows/bad.yml']
        process.argv = ['node', 'script.mts']
        assert.equal(await main(), 1)
        assert.equal(mockState.fails.length, 1)
        assert.match(mockState.fails[0]!, /DO_NOT_TRACK/)

        writeRepoFile(
          tmpMainRepo,
          '.github/workflows/bad.yml',
          'jobs:\n  build:\n    steps:\n      - uses: ./.github/actions/vowen/setup\n',
        )
        process.env['SOCKET_DEBUG'] = 'vowen:check'
        assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
        assert.equal(infoCalls.length, 1)

        infoCalls.length = 0
        process.argv = ['node', 'script.mts', '--quiet']
        assert.equal(await main(), 0)
        assert.equal(infoCalls.length, 0)
      } finally {
        process.argv = origArgv
        if (origDebug === undefined) {
          delete process.env['SOCKET_DEBUG']
        } else {
          process.env['SOCKET_DEBUG'] = origDebug
        }
      }
    })
  })
})
