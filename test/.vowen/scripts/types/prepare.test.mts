import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface HeavyJobCall {
  job: string
  root: string
}

interface PrepareMockState {
  heavyJobCalls: HeavyJobCall[]
  resolvePnpmCommand: (args: string[]) => { args: string[]; command: string }
  spawn: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number }>
  spawnCalls: SpawnCall[]
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/types/prepare.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.types.prepare.mocks')

const state: PrepareMockState = {
  heavyJobCalls: [],
  resolvePnpmCommand: args => ({ args, command: 'pnpm' }),
  spawn: async () => ({ code: 0 }),
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.prepare.mocks')]
export async function spawn(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  return await state.spawn(command, args, options)
}
`)

const ADMISSION_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.prepare.mocks')]
export async function withHeavyJob(config) {
  state.heavyJobCalls.push({ job: config.job, root: config.root })
  return await config.run()
}
`)

const PNPM_COMMAND_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.prepare.mocks')]
export function resolvePnpmCommand(args) {
  return state.resolvePnpmCommand(args)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../process/job/heavy/admission.mts') {
        return { shortCircuit: true, url: ADMISSION_MOCK_URL }
      }
      if (specifier === '../process/pnpm-command.mts') {
        return { shortCircuit: true, url: PNPM_COMMAND_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { hasTypePreparation, runPreparedTypeCheck } =
  await import('../../../../.vowen/scripts/types/prepare.mts')

test('hasTypePreparation returns false when package.json or scripts.type:prepare is absent', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-prepare-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(hasTypePreparation(dir), false)

  const manifestPath = path.join(dir, 'package.json')
  writeFileSync(manifestPath, 'null\n')
  assert.equal(hasTypePreparation(dir), false)

  writeFileSync(manifestPath, JSON.stringify({ name: 'demo' }))
  assert.equal(hasTypePreparation(dir), false)

  writeFileSync(manifestPath, JSON.stringify({ scripts: null }))
  assert.equal(hasTypePreparation(dir), false)

  writeFileSync(manifestPath, JSON.stringify({ scripts: 'invalid' }))
  assert.equal(hasTypePreparation(dir), false)

  writeFileSync(manifestPath, JSON.stringify({ scripts: { build: 'tsc' } }))
  assert.equal(hasTypePreparation(dir), false)
})

test('hasTypePreparation validates scripts.type:prepare and returns true when valid', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-prepare-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const manifestPath = path.join(dir, 'package.json')

  writeFileSync(
    manifestPath,
    JSON.stringify({ scripts: { 'type:prepare': 123 } }),
  )
  assert.throws(
    () => hasTypePreparation(dir),
    /Type preparation is invalid\..*scripts\.type:prepare/,
  )

  writeFileSync(
    manifestPath,
    JSON.stringify({ scripts: { 'type:prepare': '   ' } }),
  )
  assert.throws(() => hasTypePreparation(dir), /wanted a nonempty command/)

  writeFileSync(
    manifestPath,
    JSON.stringify({ scripts: { 'type:prepare': 'node gen.mjs' } }),
  )
  assert.equal(hasTypePreparation(dir), true)
})

test('runPreparedTypeCheck skips prepare step when not configured', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-prepare-run-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  state.heavyJobCalls = []
  state.spawnCalls = []

  let checkCalls = 0
  const code = await runPreparedTypeCheck({
    repoDir: dir,
    async check() {
      checkCalls += 1
      return 7
    },
  })

  assert.equal(code, 7)
  assert.equal(checkCalls, 1)
  assert.deepEqual(state.heavyJobCalls, [{ job: 'type', root: dir }])
  assert.deepEqual(state.spawnCalls, [])
})

test('runPreparedTypeCheck runs type:prepare and checks exit code before check()', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-prepare-run-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ scripts: { 'type:prepare': 'node gen.mjs' } }),
  )

  state.heavyJobCalls = []
  state.spawnCalls = []
  state.resolvePnpmCommand = args => ({
    args: ['/opt/pnpm.cjs', ...args],
    command: '/opt/node',
  })
  state.spawn = async () => ({ code: 0 })

  let checkCalls = 0
  const okCode = await runPreparedTypeCheck({
    repoDir,
    async check() {
      checkCalls += 1
      return 0
    },
  })

  assert.equal(okCode, 0)
  assert.equal(checkCalls, 1)
  assert.deepEqual(state.heavyJobCalls, [{ job: 'type', root: repoDir }])
  assert.deepEqual(state.spawnCalls, [
    {
      args: ['/opt/pnpm.cjs', 'run', 'type:prepare'],
      command: '/opt/node',
      options: { cwd: repoDir, stdio: 'inherit', throws: false },
    },
  ])

  state.spawnCalls = []
  state.spawn = async () => ({ code: 4 })
  let skippedCheckCalls = 0
  const failCode = await runPreparedTypeCheck({
    repoDir,
    async check() {
      skippedCheckCalls += 1
      return 0
    },
  })

  assert.equal(failCode, 4)
  assert.equal(skippedCheckCalls, 0)
  assert.equal(state.spawnCalls.length, 1)
})
