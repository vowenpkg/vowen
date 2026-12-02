import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface FixReceiptLike {
  domain: string
  exitCode: number
}

interface FixMockState {
  getScriptArgs: () => string[]
  installChildTeardownCalls: number
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  runFix: (
    domain: string,
    argv: string[],
  ) => Promise<FixReceiptLike> | FixReceiptLike
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
}

const FIX_SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/fix.mts', import.meta.url),
)
const FIX_SCRIPT_URL = pathToFileURL(FIX_SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fix.mocks')

const state: FixMockState = {
  getScriptArgs: () => [],
  installChildTeardownCalls: 0,
  isMainModule: () => true,
  runFix: async () => ({ domain: 'fix', exitCode: 0 }),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FIX_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.mocks')]
export async function runFix(domain, argv) {
  return await state.runFix(domain, argv)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const LIFECYCLE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.mocks')]
export function installChildTeardown() {
  state.installChildTeardownCalls += 1
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fix.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === FIX_SCRIPT_URL) {
      if (specifier === './fix/run.mts') {
        return { shortCircuit: true, url: FIX_RUN_MOCK_URL }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/lifecycle.mts') {
        return { shortCircuit: true, url: LIFECYCLE_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const fixModule = await import('../../../.vowen/scripts/fix.mts')

test('exports FIX_USAGE and re-exports shouldSkipCleanScope', () => {
  assert.match(fixModule.FIX_USAGE, /Usage: pnpm run fix/)
  assert.equal(typeof fixModule.shouldSkipCleanScope, 'function')
})

test('entrypoint guard installs child teardown and passes main runner to runMain', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  assert.equal(state.installChildTeardownCalls, 1)
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.help, fixModule.FIX_USAGE)
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /repairs scoped source/)

  let captured: { argv: string[]; domain: string } | undefined
  state.getScriptArgs = () => ['--staged']
  state.runFix = async (domain, argv) => {
    captured = { argv, domain }
    return { domain, exitCode: 0 }
  }

  const res = (await entry.fn()) as { data: unknown; exitCode: number }
  assert.deepEqual(captured, { argv: ['--staged'], domain: 'fix' })
  assert.equal(res.exitCode, 0)
  assert.deepEqual(res.data, { domain: 'fix', exitCode: 0 })
})

test('main rejects --ci and forwards argv to runFix with exitCode propagation', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  await assert.rejects(
    () => fixModule.main(['--ci']),
    /Saw: --ci on pnpm run fix; wanted pnpm run ci:fix/,
  )

  const calls: Array<{ argv: string[]; domain: string }> = []
  state.runFix = async (domain, argv) => {
    calls.push({ argv, domain })
    return { domain, exitCode: 2 }
  }

  const result = await fixModule.main(['--js', 'src/index.ts'])
  assert.deepEqual(calls, [{ argv: ['--js', 'src/index.ts'], domain: 'fix' }])
  assert.equal(result.exitCode, 2)
  assert.equal(process.exitCode, 2)
  assert.deepEqual(result.data, { domain: 'fix', exitCode: 2 })

  state.getScriptArgs = () => ['--all']
  state.runFix = async (domain, argv) => {
    calls.push({ argv, domain })
    return { domain, exitCode: 0 }
  }

  const defaultResult = await fixModule.main()
  assert.equal(defaultResult.exitCode, 0)
  assert.equal(process.exitCode, 0)
  assert.deepEqual(calls[1], { argv: ['--all'], domain: 'fix' })
})

test('CLI entrypoint responds to --describe --json, --help, --ci, and runFix via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [FIX_SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'fix.mts')

  const helpRun = spawnSync(process.execPath, [FIX_SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run fix/)

  const mockFixRun = path.join(dir, 'mock-fix-run.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    mockFixRun,
    `export async function runFix(domain, argv) {
  process.stdout.write(JSON.stringify({ domain, argv }) + '\\n')
  return { domain, exitCode: argv.includes('--fail') ? 3 : 0 }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ${JSON.stringify(FIX_SCRIPT_URL)} &&
      specifier === './fix/run.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(mockFixRun).href)},
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const okRun = spawnSync(
    process.execPath,
    ['--import', preload, FIX_SCRIPT_PATH, '--staged'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout.trim()), {
    argv: ['--staged'],
    domain: 'fix',
  })

  const failRun = spawnSync(
    process.execPath,
    ['--import', preload, FIX_SCRIPT_PATH, '--fail'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(failRun.status, 3)

  const ciRun = spawnSync(
    process.execPath,
    ['--import', preload, FIX_SCRIPT_PATH, '--ci'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(ciRun.status, 1)
  assert.match(ciRun.stderr, /wanted pnpm run ci:fix/)
})
