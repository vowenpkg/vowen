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

interface TypesFixMockState {
  getScriptArgs: () => string[]
  installChildTeardownCalls: number
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  runDomainFix: (
    domain: string,
    argv: string[],
  ) => Promise<FixReceiptLike> | FixReceiptLike
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: {
      describe: string
      heavyJob?: string
      help: string
      json: string
    }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/types/fix.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.types.fix.mocks')

const state: TypesFixMockState = {
  getScriptArgs: () => [],
  installChildTeardownCalls: 0,
  isMainModule: () => true,
  runDomainFix: async domain => ({ domain, exitCode: 0 }),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const LIFECYCLE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.fix.mocks')]
export function installChildTeardown() {
  state.installChildTeardownCalls += 1
}
`)

const FIX_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.fix.mocks')]
export async function runDomainFix(domain, argv) {
  return await state.runDomainFix(domain, argv)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.fix.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.fix.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.fix.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: LIFECYCLE_MOCK_URL }
      }
      if (specifier === '../fix/run.mts') {
        return { shortCircuit: true, url: FIX_RUN_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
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

const fixModule = await import('../../../../.vowen/scripts/types/fix.mts')

test('entrypoint guard installs child teardown and passes main runner to runMain', async () => {
  assert.equal(state.installChildTeardownCalls, 1)
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe:
      'repairs supported types findings and verifies the selected scope',
    heavyJob: 'type',
    help: 'Usage: pnpm run types:fix [--all | --staged | FILE...] [--dry-run]',
    json: 'result',
  })

  let captured: { argv: string[]; domain: string } | undefined
  state.getScriptArgs = () => ['--staged']
  state.runDomainFix = async (domain, argv) => {
    captured = { argv, domain }
    return { domain, exitCode: 0 }
  }

  const result = await entry.fn()
  assert.deepEqual(captured, { argv: ['--staged'], domain: 'types' })
  assert.deepEqual(result, { domain: 'types', exitCode: 0 })
})

test('main forwards script args to runDomainFix for types', async () => {
  const calls: Array<{ argv: string[]; domain: string }> = []
  state.getScriptArgs = () => ['--all', '--dry-run']
  state.runDomainFix = async (domain, argv) => {
    calls.push({ argv, domain })
    return { domain, exitCode: 2 }
  }

  const result = await fixModule.main()
  assert.deepEqual(calls, [{ argv: ['--all', '--dry-run'], domain: 'types' }])
  assert.deepEqual(result, { domain: 'types', exitCode: 2 })
})

test('CLI entrypoint responds to --describe --json, --help, and runDomainFix via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-fix-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'fix.mts')
  assert.equal(
    parsed.description,
    'repairs supported types findings and verifies the selected scope',
  )

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run types:fix/)

  const mockFixRun = path.join(dir, 'mock-fix-run.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    mockFixRun,
    `export async function runDomainFix(domain, argv) {
  const exitCode = argv.includes('--fail') ? 3 : 0
  return {
    data: { domain, argv },
    exitCode,
    summary: 'mocked types fix',
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ${JSON.stringify(SCRIPT_URL)} &&
      specifier === '../fix/run.mts'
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
    ['--import', preload, SCRIPT_PATH, '--staged', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout.trim()), {
    data: {
      argv: ['--staged'],
      domain: 'types',
    },
    exitCode: 0,
    ok: true,
  })

  const failRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fail'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(failRun.status, 3)
})
