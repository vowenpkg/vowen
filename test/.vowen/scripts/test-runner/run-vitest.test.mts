import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { tallyTestModules } from '../../../../.vowen/scripts/test-runner/run-vitest.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const RUN_VITEST_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/test-runner/run-vitest.mts',
)

function createRunVitestHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'run-vitest-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const eventsPath = path.join(dir, 'events.jsonl')
  const summaryPath = path.join(dir, 'summary.json')

  writeFileSync(
    hookPath,
    `import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest/node') {
      return { url: 'mock:vitest-node', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vitest-node') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(event) {
            appendFileSync(process.env.TEST_EVENTS_PATH, JSON.stringify(event) + '\\\\n')
          }
          export function parseCLI(argv) {
            record({ kind: 'parseCLI', argv })
            return { filter: argv.slice(1), options: { watch: process.env.TEST_KEEP_SERVER === '1' } }
          }
          export async function startVitest(mode, filter, options) {
            record({ kind: 'startVitest', mode, filter, options })
            const states = JSON.parse(process.env.TEST_CASE_STATES ?? '[]')
            const keepServer = process.env.TEST_KEEP_SERVER === '1'
            return {
              state: {
                getTestModules() {
                  return [
                    {
                      children: {
                        allTests() {
                          return states.map(state => ({ result: () => ({ state }) }))
                        },
                      },
                    },
                  ]
                },
              },
              shouldKeepServer() {
                return keepServer
              },
              async exit() {
                record({ kind: 'exit' })
              },
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  function runCli(
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ) {
    writeFileSync(eventsPath, '')
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TEST_EVENTS_PATH: eventsPath,
      ...envOverrides,
    }
    if (!Object.hasOwn(envOverrides, 'VOWEN_TEST_SUMMARY_PATH')) {
      delete env['VOWEN_TEST_SUMMARY_PATH']
    }
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, RUN_VITEST_PATH, ...args],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env,
      },
    )
    const raw = readFileSync(eventsPath, 'utf8').trim()
    const events = raw
      ? raw.split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
      : []
    return {
      events,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { runCli, summaryPath }
}

test('tallyTestModules counts passed, failed, and total across modules', () => {
  assert.deepEqual(tallyTestModules([]), { failed: 0, passed: 0, total: 0 })

  const modules = [
    {
      children: {
        allTests: () => [
          { result: () => ({ state: 'passed' }) },
          { result: () => ({ state: 'failed' }) },
        ],
      },
    },
    {
      children: {
        allTests: () => [
          { result: () => ({ state: 'skipped' }) },
          { result: () => ({ state: 'pending' }) },
          { result: () => ({ state: 'passed' }) },
        ],
      },
    },
  ]

  assert.deepEqual(tallyTestModules(modules), {
    failed: 1,
    passed: 2,
    total: 5,
  })
})

test('CLI main writes summary JSON and closes server when not watching', t => {
  const { runCli, summaryPath } = createRunVitestHarness(t)
  const res = runCli(['--json', 'test/a.test.mts', '--bail=1'], {
    TEST_CASE_STATES: JSON.stringify(['passed', 'failed', 'skipped']),
    VOWEN_TEST_SUMMARY_PATH: summaryPath,
  })

  assert.equal(res.status, 0)
  assert.deepEqual(JSON.parse(readFileSync(summaryPath, 'utf8')), {
    failed: 1,
    passed: 1,
    total: 3,
  })
  assert.deepEqual(res.events, [
    { kind: 'parseCLI', argv: ['vitest', 'test/a.test.mts', '--bail=1'] },
    {
      kind: 'startVitest',
      mode: 'test',
      filter: ['test/a.test.mts', '--bail=1'],
      options: { watch: false },
    },
    { kind: 'exit' },
  ])
})

test('CLI main skips summary write and ctx.exit when keepServer is true', t => {
  const { runCli } = createRunVitestHarness(t)
  const res = runCli(['--watch'], {
    TEST_CASE_STATES: JSON.stringify(['passed']),
    TEST_KEEP_SERVER: '1',
  })

  assert.equal(res.status, 0)
  assert.equal(
    res.events.some(event => event['kind'] === 'exit'),
    false,
  )
})

test('CLI answers --describe without starting vitest', t => {
  const { runCli } = createRunVitestHarness(t)
  const res = runCli(['--describe'])

  assert.equal(res.status, 0)
  assert.match(res.stdout, /records completed test counts/i)
  assert.deepEqual(res.events, [])
})
