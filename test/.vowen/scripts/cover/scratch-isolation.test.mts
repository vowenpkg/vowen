import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

const ENV_KEY = 'VOWEN_COVERAGE_SCRATCH_DIR'
const prevScratchDir = process.env[ENV_KEY]
delete process.env[ENV_KEY]

const { VOWEN_COVERAGE_SCRATCH_DIR_ENV, computeRunScratchDir } =
  await import('../../../../.vowen/scripts/cover/scratch-isolation.mts')

const assignedOnImport = process.env[ENV_KEY]
if (prevScratchDir === undefined) {
  delete process.env[ENV_KEY]
} else {
  process.env[ENV_KEY] = prevScratchDir
}

test('computeRunScratchDir builds deterministic per-run path under tmpdir', () => {
  const dir = computeRunScratchDir(4242, 'abcdef123456')
  assert.equal(
    dir,
    path.join(os.tmpdir(), 'vowen-coverage-runs', 'run-4242-abcdef123456'),
  )
})

test('scratch-isolation pins VOWEN_COVERAGE_SCRATCH_DIR when unset and preserves existing value', () => {
  assert.equal(VOWEN_COVERAGE_SCRATCH_DIR_ENV, ENV_KEY)
  assert.ok(
    assignedOnImport?.startsWith(
      path.join(os.tmpdir(), 'vowen-coverage-runs', `run-${process.pid}-`),
    ),
  )

  const preset = path.join(os.tmpdir(), 'vowen-coverage-runs', 'preset-run')
  const moduleUrl = new URL(
    '../../../../.vowen/scripts/cover/scratch-isolation.mts',
    import.meta.url,
  ).href
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(moduleUrl)}); process.stdout.write(process.env[${JSON.stringify(ENV_KEY)}] ?? '')`,
    ],
    {
      env: { ...process.env, [ENV_KEY]: preset },
      encoding: 'utf8',
    },
  )
  assert.equal(child.status, 0)
  assert.equal(child.stdout, preset)
})
