import assert from 'node:assert/strict'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { confirm, select } from '../../../../.vowen/scripts/stdio/prompts.mts'

type TtyStream = PassThrough & { isTTY?: boolean }

interface MockStdio {
  readonly stdin: TtyStream
  readonly stdout: TtyStream
  readonly readOutput: () => string
}

function setupStdio(
  t: test.TestContext,
  options: { readonly stdinTTY?: boolean; readonly stdoutTTY?: boolean } = {},
): MockStdio {
  const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')
  const originalStdout = Object.getOwnPropertyDescriptor(process, 'stdout')
  assert.ok(originalStdin)
  assert.ok(originalStdout)

  const stdin: TtyStream = new PassThrough()
  const stdout: TtyStream = new PassThrough()
  if (options.stdinTTY !== undefined) {
    stdin.isTTY = options.stdinTTY
  }
  if (options.stdoutTTY !== undefined) {
    stdout.isTTY = options.stdoutTTY
  }

  const chunks: Buffer[] = []
  stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk)
  })

  Object.defineProperty(process, 'stdin', {
    value: stdin,
    configurable: true,
    enumerable: true,
  })
  Object.defineProperty(process, 'stdout', {
    value: stdout,
    configurable: true,
    enumerable: true,
  })

  t.after(() => {
    Object.defineProperty(process, 'stdin', originalStdin)
    Object.defineProperty(process, 'stdout', originalStdout)
    stdin.destroy()
    stdout.destroy()
  })

  return {
    stdin,
    stdout,
    readOutput: () => Buffer.concat(chunks).toString('utf8'),
  }
}

test('confirm returns undefined when stdin or stdout is not a TTY', async t => {
  setupStdio(t, { stdinTTY: false, stdoutTTY: true })
  assert.equal(await confirm({ message: 'Continue?' }), undefined)

  setupStdio(t, { stdinTTY: true, stdoutTTY: false })
  assert.equal(await confirm({ message: 'Continue?' }), undefined)
})

test('confirm handles default suffixes and empty answers', async t => {
  {
    const { stdin, readOutput } = setupStdio(t, {
      stdinTTY: true,
      stdoutTTY: true,
    })
    const pending = confirm({ message: 'Proceed' })
    stdin.write('   \n')
    assert.equal(await pending, false)
    assert.ok(readOutput().includes('Proceed (y/N) '))
  }

  {
    const { stdin, readOutput } = setupStdio(t, {
      stdinTTY: true,
      stdoutTTY: true,
    })
    const pending = confirm({ message: 'Proceed', default: true })
    stdin.write('\n')
    assert.equal(await pending, true)
    assert.ok(readOutput().includes('Proceed (Y/n) '))
  }

  {
    const { stdin, readOutput } = setupStdio(t, {
      stdinTTY: true,
      stdoutTTY: true,
    })
    const pending = confirm({ message: 'Proceed', default: false })
    stdin.write('\n')
    assert.equal(await pending, false)
    assert.ok(readOutput().includes('Proceed (y/N) '))
  }
})

test('confirm parses affirmative and negative answers case-insensitively', async t => {
  for (const [input, expected] of [
    ['y\n', true],
    [' YES \n', true],
    ['n\n', false],
    ['no\n', false],
    ['maybe\n', false],
  ] as const) {
    const { stdin } = setupStdio(t, { stdinTTY: true, stdoutTTY: true })
    const pending = confirm({ message: 'Deploy?' })
    stdin.write(input)
    assert.equal(await pending, expected)
  }
})

test('select returns undefined when not TTY or choices are empty', async t => {
  setupStdio(t, { stdinTTY: false, stdoutTTY: true })
  assert.equal(
    await select({
      message: 'Pick',
      choices: [{ name: 'One', value: 1 }],
    }),
    undefined,
  )

  setupStdio(t, { stdinTTY: true, stdoutTTY: false })
  assert.equal(
    await select({
      message: 'Pick',
      choices: [{ name: 'One', value: 1 }],
    }),
    undefined,
  )

  setupStdio(t, { stdinTTY: true, stdoutTTY: true })
  assert.equal(
    await select({
      message: 'Pick',
      choices: [],
    }),
    undefined,
  )
})

test('select renders choices, defaults, descriptions, and returns default on empty input', async t => {
  {
    const { stdin, readOutput } = setupStdio(t, {
      stdinTTY: true,
      stdoutTTY: true,
    })
    const pending = select({
      message: 'Target',
      choices: [
        { name: 'Alpha', value: 'a', description: 'First option' },
        { name: 'Beta', value: 'b' },
      ],
      default: 'b',
    })
    stdin.write('  \n')
    assert.equal(await pending, 'b')
    const output = readOutput()
    assert.ok(output.includes('1) Alpha — First option\n'))
    assert.ok(output.includes('2) * Beta\n'))
    assert.ok(output.includes('Target [1-2, default 2] '))
  }

  {
    const { stdin, readOutput } = setupStdio(t, {
      stdinTTY: true,
      stdoutTTY: true,
    })
    const pending = select({
      message: 'Target',
      choices: [
        { name: 'Zero', value: -0 },
        { name: 'NotANumber', value: Number.NaN },
      ],
      default: 999,
    })
    stdin.write('\n')
    assert.ok(Object.is(await pending, -0))
    const output = readOutput()
    assert.ok(output.includes('1) * Zero\n'))
    assert.ok(output.includes('2) NotANumber\n'))
    assert.ok(output.includes('Target [1-2, default 1] '))
  }
})

test('select handles cancellation, valid selection, and invalid selection', async t => {
  for (const [input, expected] of [
    ['q\n', undefined],
    ['QUIT\n', undefined],
    [' Cancel \n', undefined],
    ['1\n', 'alpha'],
    ['2\n', 'beta'],
    ['0\n', undefined],
    ['3\n', undefined],
    ['1.5\n', undefined],
    ['abc\n', undefined],
  ] as const) {
    const { stdin } = setupStdio(t, { stdinTTY: true, stdoutTTY: true })
    const pending = select({
      message: 'Choose',
      choices: [
        { name: 'Alpha', value: 'alpha' },
        { name: 'Beta', value: 'beta' },
      ],
    })
    stdin.write(input)
    assert.equal(await pending, expected)
  }
})
