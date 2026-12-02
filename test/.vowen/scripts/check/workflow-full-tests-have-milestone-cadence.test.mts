import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-workflow-cadence-'),
)

const MOCK_KEY = Symbol.for('vowen.test.workflowFullTestsMilestoneCadence')
const mockState = {
  errors: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:wftmc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowFullTestsMilestoneCadence')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:wftmc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowFullTestsMilestoneCadence')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:wftmc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:wftmc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowFullTestsMilestoneCadence')]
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
        '/.vowen/scripts/check/workflow-full-tests-have-milestone-cadence.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:wftmc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:wftmc-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:wftmc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:wftmc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findCadenceViolations, main } =
  await import('../../../../.vowen/scripts/check/workflow-full-tests-have-milestone-cadence.mts')

function writeWorkflow(relPath: string, content: string): void {
  const target = path.join(tmpMainRepo, relPath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('workflow-full-tests-have-milestone-cadence', () => {
  beforeEach(() => {
    mockState.errors.length = 0
    rmSync(path.join(tmpMainRepo, '.github'), { recursive: true, force: true })
    rmSync(path.join(tmpMainRepo, 'template'), { recursive: true, force: true })
  })

  it('wires runMain when isMainModule returns true', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  describe('findCadenceViolations', () => {
    it('returns empty for non-objects, non-ordinary triggers, and non-object jobs', () => {
      assert.deepEqual(findCadenceViolations('null\n'), [])
      assert.deepEqual(findCadenceViolations('- item\n'), [])
      assert.deepEqual(
        findCadenceViolations(
          'on: schedule\njobs:\n  nightly:\n    steps:\n      - run: pnpm cover\n',
        ),
        [],
      )
      assert.deepEqual(
        findCadenceViolations(
          'on:\n  - workflow_dispatch\n  - schedule\njobs:\n  nightly:\n    steps:\n      - run: pnpm test --all\n',
        ),
        [],
      )
      assert.deepEqual(
        findCadenceViolations('on:\n  workflow_dispatch: {}\njobs: []\n'),
        [],
      )
      assert.deepEqual(
        findCadenceViolations('on: push\njobs:\n  - invalid\n'),
        [],
      )
    })

    it('skips non-object jobs, jobs without array steps, and milestone-gated jobs', () => {
      const yaml = [
        'on: [schedule, pull_request]',
        'jobs:',
        '  scalar_job: true',
        '  no_steps:',
        '    runs-on: ubuntu-latest',
        '  scheduled_only:',
        "    if: github.event_name == 'schedule'",
        '    steps:',
        '      - run: pnpm cover',
        '  manual_only:',
        "    if: github.event_name == 'workflow_dispatch'",
        '    steps:',
        '      - run: pnpm test --all',
        '  tag_only:',
        "    if: startsWith(github.ref, 'refs/tags/')",
        '    steps:',
        '      - run: pnpm run cover',
        '  ordinary_safe:',
        '    steps:',
        '      - invalid-step',
        '      - run: pnpm test --ci',
        '      - with:',
        '          main-script: pnpm coverage-aggregate',
      ].join('\n')
      assert.deepEqual(findCadenceViolations(yaml), [])
    })

    it('flags full test commands on ordinary triggers across run and with scripts', () => {
      const yaml = [
        'on:',
        '  pull_request: {}',
        'jobs:',
        '  negated_if:',
        "    if: github.event_name != 'pull_request'",
        '    steps:',
        '      - run: pnpm run test --all',
        '  both_if:',
        "    if: github.event_name == 'schedule' || github.event_name == 'push'",
        '    steps:',
        '      - uses: actions/github-script@v7',
        '        with:',
        '          setup-script: 123',
        '          main-script: pnpm cover --report',
        '  setup_script_job:',
        '    steps:',
        '      - uses: ./.github/actions/custom',
        '        with:',
        '          setup-script: pnpm run cover',
      ].join('\n')

      assert.deepEqual(findCadenceViolations(yaml), [
        { job: 'negated_if', command: 'pnpm run test --all' },
        { job: 'both_if', command: 'pnpm cover --report' },
        { job: 'setup_script_job', command: 'pnpm run cover' },
      ])
    })

    it('recognizes string push trigger and comments cannot disguise commands', () => {
      const yaml = [
        'on: push',
        'jobs:',
        '  ci:',
        '    steps:',
        '      - run: |',
        '          pnpm test --all',
      ].join('\n')
      assert.deepEqual(findCadenceViolations(yaml), [
        { job: 'ci', command: 'pnpm test --all' },
      ])
    })
  })

  describe('main', () => {
    it('passes cleanly when workflow dirs are absent or workflows only run affected tests', async t => {
      const origDebug = process.env['SOCKET_DEBUG']
      const origExitCode = process.exitCode
      const infoCalls: unknown[][] = []
      t.mock.method(console, 'info', (...args: unknown[]) => {
        infoCalls.push(args)
      })

      try {
        process.env['SOCKET_DEBUG'] = 'vowen:check'
        process.exitCode = undefined
        await mockState.runMainCalls[0]!.fn()
        assert.equal(process.exitCode, undefined)
        assert.equal(mockState.errors.length, 0)
        assert.equal(infoCalls.length, 1)
      } finally {
        process.exitCode = origExitCode
        if (origDebug === undefined) {
          delete process.env['SOCKET_DEBUG']
        } else {
          process.env['SOCKET_DEBUG'] = origDebug
        }
      }
    })

    it('scans live and template workflows, ignores lock/non-yaml files, and flags findings', async () => {
      writeWorkflow('.github/workflows/README.txt', 'ignore')
      writeWorkflow(
        '.github/workflows/agent.lock.yml',
        'on: push\njobs:\n  a:\n    steps:\n      - run: pnpm cover\n',
      )
      writeWorkflow(
        '.github/workflows/ci.yml',
        'on: push\njobs:\n  test:\n    steps:\n      - run: pnpm cover\n',
      )
      writeWorkflow(
        'template/base/universal/.github/workflows/ci.yaml',
        'on:\n  pull_request: {}\njobs:\n  full:\n    steps:\n      - run: pnpm test --all\n',
      )

      const origExitCode = process.exitCode
      try {
        process.exitCode = undefined
        await main()
        assert.equal(process.exitCode, 1)
        assert.equal(mockState.errors.length, 3)
        assert.match(mockState.errors[0]!, /2 finding\(s\):/)
        assert.match(mockState.errors[1]!, /\.github\/workflows\/ci\.yml/)
        assert.match(
          mockState.errors[2]!,
          /template\/base\/universal\/\.github\/workflows\/ci\.yaml/,
        )
      } finally {
        process.exitCode = origExitCode
      }
    })
  })
})
