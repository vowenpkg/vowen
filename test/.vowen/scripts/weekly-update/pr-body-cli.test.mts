import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import type * as PrBodyCliModule from '../../../../.vowen/scripts/weekly-update/pr-body-cli.mts'

interface RunMainCall {
  fn: () => unknown
  meta: ScriptMeta | undefined
}

interface CliMockState {
  isMainCalls: string[]
  runMainCalls: RunMainCall[]
}

const MOCK_KEY = Symbol.for('vowen.weeklyUpdate.prBodyCli.test.mocks')
const mockState: CliMockState = {
  isMainCalls: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'weekly-update/pr-body-cli.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const MOCK_IS_MAIN_URL = 'mock:pr-body-cli-is-main?pr-body-cli-test=1'
const MOCK_RUN_MAIN_URL = 'mock:pr-body-cli-run-main?pr-body-cli-test=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_IS_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.weeklyUpdate.prBodyCli.test.mocks')]
          export function isMainModule(metaUrl) {
            state.isMainCalls.push(metaUrl)
            return true
          }
        `,
      }
    }
    if (url === MOCK_RUN_MAIN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.weeklyUpdate.prBodyCli.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: MOCK_IS_MAIN_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MOCK_RUN_MAIN_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { flag, flags, main, readOrEmpty, readStdin } = (await import(
  CLI_URL
)) as typeof PrBodyCliModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function stubProcessStdin(
  t: test.TestContext,
  opts: { chunks?: Buffer[] | undefined; isTTY: boolean },
): void {
  const originalStdinDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'stdin',
  )
  const stream = new PassThrough() as PassThrough & { isTTY?: boolean }
  stream.isTTY = opts.isTTY
  if (!opts.isTTY) {
    for (const chunk of opts.chunks ?? []) {
      stream.write(chunk)
    }
    stream.end()
  }
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: stream,
  })
  t.after(() => {
    if (originalStdinDescriptor) {
      Object.defineProperty(process, 'stdin', originalStdinDescriptor)
    }
  })
}

test('flag and flags extract single and repeated CLI arguments', () => {
  const argv = [
    '--base',
    'main',
    '--line',
    'chore: one',
    '--line',
    'chore: two',
    '--trailing',
  ]
  assert.equal(flag(argv, '--base'), 'main')
  assert.equal(flag(argv, '--missing'), undefined)
  assert.equal(flag(argv, '--trailing'), undefined)

  assert.deepEqual(flags(argv, '--line'), ['chore: one', 'chore: two'])
  assert.deepEqual(flags(argv, '--missing'), [])
  assert.deepEqual(flags(argv, '--trailing'), [])
})

test('readOrEmpty reads existing files and returns empty string for absent or unreadable paths', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'weekly-update-pr-body-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const existing = path.join(dir, 'sample.txt')
  writeFileSync(existing, 'hello world\n', 'utf8')

  assert.equal(readOrEmpty(undefined), '')
  assert.equal(readOrEmpty(''), '')
  assert.equal(readOrEmpty(existing), 'hello world\n')
  assert.equal(readOrEmpty(path.join(dir, 'does-not-exist.txt')), '')
})

test('readStdin returns empty string on TTY and concatenates piped chunks', async t => {
  stubProcessStdin(t, { isTTY: true })
  assert.equal(await readStdin(), '')

  stubProcessStdin(t, {
    chunks: [Buffer.from('previous '), Buffer.from('body')],
    isTTY: false,
  })
  assert.equal(await readStdin(), 'previous body')
})

test('main composes PR body from files, flags, and stdin or defaults', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'weekly-update-pr-body-main-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const beforePkg = path.join(dir, 'before.json')
  const afterPkg = path.join(dir, 'after.json')
  const beforeWs = path.join(dir, 'before.yaml')
  const afterWs = path.join(dir, 'after.yaml')
  writeFileSync(
    beforePkg,
    JSON.stringify({ dependencies: { vitest: 'catalog:' } }),
  )
  writeFileSync(
    afterPkg,
    JSON.stringify({ dependencies: { vitest: 'catalog:' } }),
  )
  writeFileSync(beforeWs, 'catalog:\n  vitest: 1.0.0\n')
  writeFileSync(afterWs, 'catalog:\n  vitest: 1.1.0\n')

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  // First run: explicit flags, whitespace-only stdin -> previous is undefined.
  process.argv = [
    process.execPath,
    CLI_PATH,
    '--base',
    'release',
    '--date',
    '2026-08-04',
    '--run-url',
    'https://example.test/runs/10',
    '--before-pkg',
    beforePkg,
    '--after-pkg',
    afterPkg,
    '--before-workspace',
    beforeWs,
    '--after-workspace',
    afterWs,
    '--line',
    'chore(deps): bump vitest',
  ]
  stubProcessStdin(t, { chunks: [Buffer.from('   \n')], isTTY: false })
  let writtenFirst = ''
  const writeMock = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      writtenFirst += String(chunk)
      return true
    },
  )

  await main()
  assert.match(writtenFirst, /^## Rolling dependency update/u)
  assert.match(writtenFirst, /rebuilt from `release` on every run/u)
  assert.match(writtenFirst, /`vitest` \| 1\.0\.0 \| 1\.1\.0/u)
  assert.match(writtenFirst, /chore\(deps\): bump vitest/u)
  writeMock.mock.restore()

  // Second run: defaults (--base main, today's date, empty runUrl) + non-empty stdin via entrypoint wrapper.
  assert.equal(mockState.isMainCalls.length, 1)
  assert.equal(mockState.isMainCalls[0], CLI_URL)
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta?.json, 'result')

  process.argv = [process.execPath, CLI_PATH]
  stubProcessStdin(t, { chunks: [Buffer.from(writtenFirst)], isTTY: false })
  let writtenSecond = ''
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    writtenSecond += String(chunk)
    return true
  })

  await mockState.runMainCalls[0]!.fn()
  const today = new Date().toISOString().slice(0, 10)
  assert.ok(writtenSecond.includes(`rebuilt from \`release\``))
  assert.ok(writtenSecond.includes(`<summary>${today} —`))
  assert.ok(
    writtenSecond.includes('_No dependency ranges changed in this run._'),
  )
})

test('pr-body-cli.mts handles --describe --json, --help, and piped stdin in a child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'weekly-update-pr-body-proc-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'pr-body-cli.mts')
  assert.match(manifest.description, /rolling dependency PR/u)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: printf/u)

  const execRun = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      '--base',
      'main',
      '--date',
      '2026-08-04',
      '--run-url',
      'https://example.test/1',
    ],
    { cwd: dir, encoding: 'utf8', input: '' },
  )
  assert.equal(execRun.status, 0, execRun.stderr)
  assert.match(execRun.stdout, /## Rolling dependency update/u)
})
