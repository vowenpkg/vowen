import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { resolveRoundSeed, runRound } from '../../../scripts/quality/round.mts'

test('round seed prefers an explicit option over environment and random bytes', () => {
  assert.equal(
    resolveRoundSeed(7, '8', () => Buffer.from([9, 0, 0, 0])),
    7,
  )
})

test('round seed accepts the environment value when no option is set', () => {
  assert.equal(
    resolveRoundSeed(undefined, '8', () => Buffer.from([9, 0, 0, 0])),
    8,
  )
})

test('round seed uses injected random bytes when no seed is configured', () => {
  assert.equal(
    resolveRoundSeed(undefined, undefined, () => Buffer.from([9, 0, 0, 0])),
    9,
  )
})

test('round runner generates cases and invokes Node tests with isolated environment', t => {
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })
  let generatedOptions: unknown
  let invocation: unknown[] = []
  let childEnvironment: NodeJS.ProcessEnv | undefined
  const outcome = runRound(
    { seed: 17, rounds: 3, directory: '/tmp/vowen-round-fixture' },
    {
      environment: {
        VOWEN_FUZZ_SEED: '19',
        VOWEN_FUZZ_ROUNDS: '5',
        NODE_TEST_CONTEXT: 'child',
      },
      generate: options => {
        generatedOptions = options
        return [{ filename: 'seed-17.test.mts' }]
      },
      spawnSync: (command, args, options) => {
        invocation = [command, ...args]
        childEnvironment = options.env
        return { status: 0 }
      },
      log: () => {},
      error: assert.fail,
    },
  )

  assert.deepEqual(generatedOptions, {
    seed: 17,
    rounds: 3,
    directory: '/tmp/vowen-round-fixture',
  })
  assert.deepEqual(invocation, [
    process.execPath,
    '--test',
    '/tmp/vowen-round-fixture/seed-17.test.mts',
  ])
  assert.equal(childEnvironment?.NODE_TEST_CONTEXT, undefined)
  assert.deepEqual(outcome, { seed: 17, rounds: 3, generated: 1, status: 0 })
  assert.equal(process.exitCode, 0)
})

test('round runner reports spawn errors and maps a missing exit status to failure', t => {
  const previousExitCode = process.exitCode
  t.after(() => {
    process.exitCode = previousExitCode
  })
  const errors: string[] = []
  const outcome = runRound(
    {},
    {
      environment: {},
      randomBytes: () => Buffer.from([4, 0, 0, 0]),
      generate: ({ seed, rounds, directory }) => {
        assert.equal(seed, 4)
        assert.equal(rounds, 64)
        assert.ok(directory.endsWith('/test/generated'))
        return []
      },
      spawnSync: () => ({ error: new Error('Node could not start') }),
      log: () => {},
      error: message => errors.push(message),
    },
  )

  assert.deepEqual(errors, ['Node could not start'])
  assert.deepEqual(outcome, { seed: 4, rounds: 64, generated: 0, status: 1 })
  assert.equal(process.exitCode, 1)
})

test('fuzz CLI reports an invalid round count before writing generated cases', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-round-cli-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const script = fileURLToPath(
    new URL('../../../scripts/quality/round.mts', import.meta.url),
  )
  const result = spawnSync(process.execPath, [script], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, VOWEN_FUZZ_ROUNDS: '0' },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /rounds must be 1\.\.10000/)
})
