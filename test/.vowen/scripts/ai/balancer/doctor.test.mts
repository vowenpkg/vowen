import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  logger,
  main,
  runTypeSafeDoctor,
  SCRIPT_META,
} from '../../../../../.vowen/scripts/ai/balancer/doctor.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/doctor.mts',
    import.meta.url,
  ),
)

test('SCRIPT_META and main() option validation behave as documented', async t => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /TypeSafe models route/)
  assert.match(SCRIPT_META.help, /--fix/)
  assert.equal(typeof logger.log, 'function')

  const savedArgv = process.argv
  t.after(() => {
    process.argv = savedArgv
  })

  process.argv = ['node', 'doctor.mts', '--bogus']
  await assert.rejects(
    () => main(),
    /Unknown ai-balancer doctor option\. Use pnpm run ai-balancer:doctor or pnpm run ai-balancer:doctor --fix\./,
  )
})

test('runTypeSafeDoctor rejects when fix is enabled and supervised refresh is unavailable', async () => {
  let installed = false
  let verified = false
  await assert.rejects(
    () =>
      runTypeSafeDoctor(
        { fix: true },
        {
          installCapability: async () => {
            installed = true
          },
          refresh: async () => ({
            message: 'unavailable',
            status: 'unavailable',
          }),
          verify: async () => {
            verified = true
          },
        },
      ),
    /AI balancer repair failed\. Where: supervised service\./,
  )
  assert.equal(installed, true)
  assert.equal(verified, false)
})

test('doctor CLI entrypoint and default dependencies run cleanly via registerHooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-doctor-test-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const statePath = path.join(tmp, 'state.json')
  const scriptOutMock = path.join(tmp, 'script-output-mock.mjs')
  const loopbackMock = path.join(tmp, 'loopback-mock.mjs')
  const refreshMock = path.join(tmp, 'refresh-mock.mjs')
  const serviceMock = path.join(tmp, 'service-mock.mjs')
  const clientMock = path.join(tmp, 'client-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    scriptOutMock,
    `import process from 'node:process'
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  const writeOut = msg => process.stdout.write(msg + '\\n')
  const writeErr = msg => process.stderr.write(msg + '\\n')
  return {
    info: writeOut,
    log: writeOut,
    success: writeOut,
    warn: writeErr,
    error: writeErr,
    fail: writeErr,
  }
}
`,
  )

  writeFileSync(
    loopbackMock,
    `import { readFileSync, writeFileSync } from 'node:fs'
export async function installTypeSafeLoopbackCapability() {
  const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'))
  state.calls.push('installCapability')
  writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state))
}
`,
  )

  writeFileSync(
    refreshMock,
    `import { readFileSync, writeFileSync } from 'node:fs'
export async function requestBalancerRefresh(config) {
  const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'))
  const supervisedResult = await config.supervised(1234)
  state.calls.push({ refresh: true, supervisedResult })
  writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state))
  return { message: 'ok', status: state.refreshStatus ?? 'refreshed' }
}
`,
  )

  writeFileSync(
    serviceMock,
    `export async function serviceOwnsProcess() {
  return true
}
`,
  )

  writeFileSync(
    clientMock,
    `import { readFileSync, writeFileSync } from 'node:fs'
export async function verifyTypeSafeLocalModels() {
  const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'))
  state.calls.push('verify')
  writeFileSync(${JSON.stringify(statePath)}, JSON.stringify(state))
}
`,
  )

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const map = new Map([
  ['../../process/script-output.mts', ${JSON.stringify(pathToFileURL(scriptOutMock).href)}],
  ['./loopback-auth.mts', ${JSON.stringify(pathToFileURL(loopbackMock).href)}],
  ['./refresh/control.mts', ${JSON.stringify(pathToFileURL(refreshMock).href)}],
  ['./service/index.mts', ${JSON.stringify(pathToFileURL(serviceMock).href)}],
  ['./typesafe/client.mts', ${JSON.stringify(pathToFileURL(clientMock).href)}],
])
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/ai/balancer/doctor.mts')) {
      const target = map.get(specifier)
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  // 1. CLI entrypoint without --fix
  writeFileSync(statePath, JSON.stringify({ calls: [] }))
  const checkRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath],
    { encoding: 'utf8' },
  )
  assert.equal(checkRes.status, 0, checkRes.stderr)
  assert.match(
    checkRes.stdout,
    /ai-balancer doctor: TypeSafe models route is ready\./,
  )

  // 2. CLI entrypoint with --fix
  writeFileSync(
    statePath,
    JSON.stringify({ calls: [], refreshStatus: 'refreshed' }),
  )
  const fixRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--fix'],
    { encoding: 'utf8' },
  )
  assert.equal(fixRes.status, 0, fixRes.stderr)
  assert.match(
    fixRes.stdout,
    /ai-balancer doctor: TypeSafe models route is ready\./,
  )

  // 3. CLI entrypoint with --help
  const helpRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run ai-balancer:doctor \[--fix\]/)

  // 4. Direct runTypeSafeDoctor with default dependencies (fix: false and fix: true)
  const directRes = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { main, runTypeSafeDoctor } from ${JSON.stringify(pathToFileURL(scriptPath).href)}

writeFileSync(${JSON.stringify(statePath)}, JSON.stringify({ calls: [], refreshStatus: 'pending' }))
assert.equal(await runTypeSafeDoctor({ fix: false }), 0)
assert.equal(await runTypeSafeDoctor({ fix: true }), 0)
const state = JSON.parse(readFileSync(${JSON.stringify(statePath)}, 'utf8'))
assert.deepEqual(state.calls, [
  'verify',
  'installCapability',
  { refresh: true, supervisedResult: true },
  'verify',
])
process.argv = ['node', 'doctor.mts', '--fix']
assert.equal(await main(), 0)
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(directRes.status, 0, directRes.stderr)
})
