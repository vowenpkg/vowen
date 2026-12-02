import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chooseSnapshot,
  defaultArgs,
  showSetupSteps,
  snapshotRequested,
  wizardGroupStatus,
} from '../../../src/vowen/cli.mts'
import { detectAgent } from '../../../packages/pasta/src/detect-agent.mts'

test('default arguments choose guide only for an interactive human terminal', () => {
  const args = ['inspect']
  assert.equal(defaultArgs(args, { stdinIsTTY: false }), args)
  assert.deepEqual(
    defaultArgs([], { stdinIsTTY: false, stdoutIsTTY: true, isAgent: false }),
    ['--help'],
  )
  assert.deepEqual(
    defaultArgs([], { stdinIsTTY: true, stdoutIsTTY: false, isAgent: false }),
    ['--help'],
  )
  assert.deepEqual(
    defaultArgs([], { stdinIsTTY: true, stdoutIsTTY: true, isAgent: true }),
    ['--help'],
  )
  assert.deepEqual(
    defaultArgs([], { stdinIsTTY: true, stdoutIsTTY: true, isAgent: false }),
    ['guide'],
  )
  assert.deepEqual(
    defaultArgs([], { stdinIsTTY: true, stdoutIsTTY: true }),
    detectAgent().isAgent ? ['--help'] : ['guide'],
  )
  assert.deepEqual(defaultArgs([], { stdoutIsTTY: true, isAgent: false }), [
    '--help',
  ])
  assert.deepEqual(defaultArgs([], { stdinIsTTY: true, isAgent: false }), [
    '--help',
  ])
})

test('setup instructions respect JSON output and home-directory fallbacks', t => {
  const previousHome = process.env.VOWEN_HOME
  const previousLog = console.log
  const output: string[] = []
  console.log = (...values) => output.push(values.join(' '))
  t.after(() => {
    console.log = previousLog
    if (previousHome === undefined) {
      delete process.env.VOWEN_HOME
    } else {
      process.env.VOWEN_HOME = previousHome
    }
  })

  showSetupSteps({ json: false, home: '/explicit/home' }, 'codex', true, true)
  assert.equal(output.length, 3)
  assert.ok(output[1].includes('/explicit/home'))
  output.length = 0

  process.env.VOWEN_HOME = '/environment/home'
  showSetupSteps({ json: false }, undefined, true, false)
  assert.deepEqual(output, [
    '  Build machine-local hooks under /environment/home.',
  ])
  output.length = 0

  delete process.env.VOWEN_HOME
  showSetupSteps({ json: false }, undefined, true, false)
  assert.deepEqual(output, ['  Build machine-local hooks under ~/.vowen.'])
  output.length = 0

  showSetupSteps({ json: true }, 'codex', true, true)
  assert.deepEqual(output, [])
})

test('wizard summaries report group readiness and snapshot choice', async () => {
  assert.equal(wizardGroupStatus(new Set(['a', 'b']), ['a', 'b']), 'Ready')
  assert.equal(wizardGroupStatus(new Set(['a']), ['a', 'b']), 'Setup needed')
  assert.equal(snapshotRequested(' yes '), true)
  assert.equal(snapshotRequested('n'), false)
  let asked = false
  const prompt = {
    question: async () => {
      asked = true
      return 'yes'
    },
  }
  assert.equal(await chooseSnapshot([], prompt), false)
  assert.equal(asked, false)
  assert.equal(await chooseSnapshot(['hook/check'], prompt), true)
  assert.equal(
    await chooseSnapshot(['hook/check'], { question: async () => 'no' }),
    false,
  )
})
