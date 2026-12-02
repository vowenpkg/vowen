import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const PRELOAD_MODULE_PATH =
  '../../../../.vowen/scripts/test/profile-preload.mts'
const PRELOAD_FILE_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/test/profile-preload.mts'),
).href

test('ordinary import exposes URL without mutating process.execArgv', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import process from 'node:process'
const before = [...process.execArgv]
const mod = await import(${JSON.stringify(PRELOAD_FILE_URL)})
assert.equal(mod.TEST_PROFILE_PRELOAD_URL, ${JSON.stringify(PRELOAD_FILE_URL)})
assert.deepEqual(process.execArgv, before)\n`,
    ],
    {
      encoding: 'utf8',
      env: {
        NODE_V8_COVERAGE: '',
        PATH: process.env['PATH'],
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)
})

test('profileWorkers query parameter appends missing CPU profiler flags without duplicating existing ones', async t => {
  const originalExecArgv = [...process.execArgv]
  t.after(() => {
    process.execArgv.splice(0, process.execArgv.length, ...originalExecArgv)
  })

  const expectedDirectory = path.resolve(process.cwd(), '.vowen/scripts/test')
  const expectedCpuProfDirFlag = `--cpu-prof-dir=${expectedDirectory}`
  const cleaned = process.execArgv.filter(
    arg => arg !== '--cpu-prof' && arg !== expectedCpuProfDirFlag,
  )
  cleaned.push('--cpu-prof')
  process.execArgv.splice(0, process.execArgv.length, ...cleaned)

  const preloaded = await import(`${PRELOAD_MODULE_PATH}?profileWorkers=1`)
  assert.match(preloaded.TEST_PROFILE_PRELOAD_URL, /\?profileWorkers=1$/u)
  assert.equal(process.execArgv.filter(arg => arg === '--cpu-prof').length, 1)
  assert.equal(
    process.execArgv.filter(arg => arg === expectedCpuProfDirFlag).length,
    1,
  )
})
