import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const LOCKSTEP_PATH = path.join(REPO_ROOT, '.vowen/scripts/lockstep.mts')
const LOCKSTEP_URL = pathToFileURL(LOCKSTEP_PATH).href

// Intercept lockstep/cli.mts before importing lockstep.mts so the non-main
// module import test stays isolated from lockstep/cli.mts transitive imports.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/lockstep/cli.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const SCRIPT_META = {
            describe: 'stub lockstep cli',
            help: 'Usage: pnpm run lockstep [flags]',
            json: 'native',
          }
          export function main() {
            throw new Error('Unexpected main() call during non-main import')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const lockstepModule = await import('../../../.vowen/scripts/lockstep.mts')

function createLockstepHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-cli-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const logPath = path.join(dir, 'events.jsonl')
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'lockstep-fixture', version: '1.2.3' }),
  )

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

const LOCKSTEP_URL = ${JSON.stringify(LOCKSTEP_URL)}

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/lockstep/cli.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export const SCRIPT_META = {
            describe: 'validates every lockstep.json row against its upstream or sibling ports',
            help: 'Usage: pnpm run lockstep [flags]',
            json: 'native',
          }
          export function main() {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'main', argv: process.argv.slice(2) }) + '\\\\n',
            )
            if (process.env.TEST_MAIN_THROW === '1') {
              throw new Error('boom from lockstep main')
            }
            const code = Number(process.env.TEST_MAIN_EXIT_CODE ?? '0')
            return code
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LOCKSTEP_URL && specifier === './lockstep/cli.mts') {
      return nextResolve(specifier, context)
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const runCli = (
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    writeFileSync(logPath, '')
    const baseEnv = { ...process.env }
    delete baseEnv['NODE_COMPILE_CACHE']
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, LOCKSTEP_PATH, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...baseEnv,
          TEST_LOG_PATH: logPath,
          ...envOverrides,
        },
      },
    )
    const content = readFileSync(logPath, 'utf8').trim()
    const events = content
      ? content
          .split('\n')
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
    return {
      events,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { runCli }
}

test('importing lockstep.mts as a non-main module has no side effects', () => {
  assert.equal(typeof lockstepModule, 'object')
  assert.equal(process.exitCode, undefined)
})

test('lockstep CLI supports --describe --json and --help without invoking main', t => {
  const { runCli } = createLockstepHarness(t)

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
    version: string
  }
  assert.equal(meta.name, 'lockstep.mts')
  assert.equal(meta.version, '1.2.3')
  assert.match(meta.description, /lockstep\.json/)
  assert.deepEqual(described.events, [])

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(helped.stdout, /Usage: pnpm run lockstep/)
  assert.deepEqual(helped.events, [])
})

test('lockstep CLI executes main via runMain and propagates exit codes and errors', t => {
  const { runCli } = createLockstepHarness(t)

  const okRun = runCli(['--offline', '--id', 'row-1'])
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(okRun.events, [
    { argv: ['--offline', '--id', 'row-1'], kind: 'main' },
  ])

  const driftRun = runCli(['--json'], { TEST_MAIN_EXIT_CODE: '2' })
  assert.equal(driftRun.status, 2, driftRun.stderr)
  assert.deepEqual(driftRun.events, [{ argv: ['--json'], kind: 'main' }])

  const thrownRun = runCli([], { TEST_MAIN_THROW: '1' })
  assert.equal(thrownRun.status, 1)
  assert.match(thrownRun.stderr, /boom from lockstep main/)
})
