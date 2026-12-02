import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  flag,
  main,
  parsePrs,
  prAuthorIsBot,
  prLabelNames,
  readStdin,
} from '../../../../.vowen/scripts/weekly-update/superseded-cli.mts'

const CLI_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/weekly-update/superseded-cli.mts',
    import.meta.url,
  ),
)

function stubStdin(t: test.TestContext, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value,
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(process, 'stdin', original)
    }
  })
}

function stubArgv(t: test.TestContext, args: string[]): void {
  const original = process.argv
  process.argv = ['node', CLI_PATH, ...args]
  t.after(() => {
    process.argv = original
  })
}

test('flag returns the argument following a flag name or undefined', () => {
  assert.equal(flag(['--branch', 'weekly-update'], '--branch'), 'weekly-update')
  assert.equal(flag(['--other', 'x'], '--branch'), undefined)
  assert.equal(flag(['--branch'], '--branch'), undefined)
})

test('prLabelNames extracts label names and ignores unrecognized shapes', () => {
  assert.deepEqual(prLabelNames(null), [])
  assert.deepEqual(prLabelNames('dependencies'), [])
  assert.deepEqual(prLabelNames({ name: 'dependencies' }), [])
  assert.deepEqual(
    prLabelNames([
      { name: 'dependencies' },
      { name: null },
      { name: 42 },
      {},
      null,
      'raw-string',
    ]),
    ['dependencies', '', '42', '', '', ''],
  )
})

test('prAuthorIsBot recognizes all four bot shapes and rejects non-bots', () => {
  assert.equal(prAuthorIsBot(null), false)
  assert.equal(prAuthorIsBot(undefined), false)
  assert.equal(prAuthorIsBot('bot'), false)

  assert.equal(prAuthorIsBot({ is_bot: true }), true)
  assert.equal(prAuthorIsBot({ isBot: true }), true)
  assert.equal(prAuthorIsBot({ login: 'vowen-bot[bot]' }), true)
  assert.equal(prAuthorIsBot({ __typename: 'Bot' }), true)

  assert.equal(
    prAuthorIsBot({
      is_bot: false,
      isBot: false,
      login: 'octocat',
      __typename: 'User',
    }),
    false,
  )
  assert.equal(prAuthorIsBot({}), false)
})

test('parsePrs handles invalid payloads and normalizes PR objects', () => {
  assert.deepEqual(parsePrs('not json'), [])
  assert.deepEqual(parsePrs('{"number": 1}'), [])
  assert.deepEqual(parsePrs('null'), [])

  const parsed = parsePrs(
    JSON.stringify([
      null,
      'invalid-entry',
      {
        number: '12',
        headRefName: 'deps/one',
        isCrossRepository: false,
        labels: [{ name: 'dependencies' }, { name: 'automation' }],
        author: { isBot: true },
      },
      {
        number: 15,
        headRefName: null,
        isCrossRepository: 'unknown',
        labels: 'invalid',
        author: null,
      },
    ]),
  )

  assert.deepEqual(parsed, [
    {
      number: 12,
      headRefName: 'deps/one',
      isCrossRepository: false,
      labels: ['dependencies', 'automation'],
      authorIsBot: true,
    },
    {
      number: 15,
      headRefName: '',
      isCrossRepository: undefined,
      labels: [],
      authorIsBot: false,
    },
  ])
})

test('readStdin returns empty string for TTY and decodes piped chunks otherwise', async t => {
  stubStdin(t, { isTTY: true })
  assert.equal(await readStdin(), '')

  stubStdin(t, {
    isTTY: false,
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('[{"number":1}]', 'utf8')
      yield Buffer.from('', 'utf8')
    },
  })
  assert.equal(await readStdin(), '[{"number":1}]')
})

test('main writes sorted tab-separated PR lines when superseded PRs exist', async t => {
  const chunks: string[] = []
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    },
  )

  stubArgv(t, ['--branch', 'custom-rolling'])
  stubStdin(t, {
    isTTY: false,
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(
        JSON.stringify([
          {
            number: 25,
            headRefName: 'deps/old-b',
            isCrossRepository: true,
            labels: [{ name: 'dependencies' }, { name: 'automation' }],
            author: { login: 'bot[bot]' },
          },
          {
            number: 7,
            headRefName: 'deps/old-a',
            isCrossRepository: false,
            labels: [{ name: 'dependencies' }, { name: 'automation' }],
            author: { is_bot: true },
          },
          {
            number: 99,
            headRefName: 'custom-rolling',
            isCrossRepository: false,
            labels: [{ name: 'dependencies' }, { name: 'automation' }],
            author: { is_bot: true },
          },
        ]),
        'utf8',
      )
    },
  })

  await main()
  assert.equal(chunks.join(''), '7\tdeps/old-a\ttrue\n25\tdeps/old-b\tfalse\n')
})

test('main defaults branch to weekly-update and writes nothing when no PRs are superseded', async t => {
  const chunks: string[] = []
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString())
      return true
    },
  )

  stubArgv(t, [])
  stubStdin(t, {
    isTTY: false,
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(
        JSON.stringify([
          {
            number: 1,
            headRefName: 'weekly-update',
            isCrossRepository: false,
            labels: [{ name: 'dependencies' }, { name: 'automation' }],
            author: { __typename: 'Bot' },
          },
        ]),
        'utf8',
      )
    },
  })

  await main()
  assert.equal(chunks.join(''), '')
})

test('CLI entrypoint responds to --describe, --help, and piped gh JSON', () => {
  const describeResult = spawnSync(process.execPath, [CLI_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeResult.status, 0)
  assert.match(describeResult.stdout, /supersedes/i)

  const helpResult = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0)
  assert.match(helpResult.stdout, /--branch <name>/)

  const runResult = spawnSync(
    process.execPath,
    [CLI_PATH, '--branch', 'weekly-update'],
    {
      encoding: 'utf8',
      input: JSON.stringify([
        {
          number: 42,
          headRefName: 'deps/legacy',
          isCrossRepository: false,
          labels: [{ name: 'dependencies' }, { name: 'automation' }],
          author: { isBot: true },
        },
      ]),
    },
  )
  assert.equal(runResult.status, 0)
  assert.equal(runResult.stdout, '42\tdeps/legacy\ttrue\n')
})
