import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as adapter from '../../../scripts/cli/optique.mts'
import * as constructs from '@optique/core/constructs'
import * as primitives from '@optique/core/primitives'
import * as modifiers from '@optique/core/modifiers'
import * as values from '@optique/core/valueparser'

const helper = fileURLToPath(
  new URL('../../../scripts/cli/optique.mts', import.meta.url),
)

test('Optique adapter re-exports its complete callable surface by identity', () => {
  for (const [name, source] of [
    ['object', constructs],
    ['or', constructs],
    ['argument', primitives],
    ['command', primitives],
    ['constant', primitives],
    ['flag', primitives],
    ['option', primitives],
    ['multiple', modifiers],
    ['optional', modifiers],
    ['withDefault', modifiers],
    ['integer', values],
    ['string', values],
  ] as const) {
    assert.equal(adapter[name], source[name])
    assert.equal(typeof adapter[name], 'function')
  }
  assert.equal(typeof adapter.parse, 'function')
})

test('Optique adapter parses a command with composed arguments and modifiers', () => {
  const parser = adapter.or(
    adapter.command(
      'run',
      adapter.object({
        kind: adapter.constant('run'),
        input: adapter.argument(adapter.string()),
        count: adapter.withDefault(
          adapter.option('--count', adapter.integer()),
          1,
        ),
        tags: adapter.multiple(adapter.option('--tag', adapter.string())),
        label: adapter.optional(adapter.option('--label', adapter.string())),
        verbose: adapter.withDefault(adapter.flag('--verbose'), false),
      }),
    ),
  )
  assert.deepEqual(
    adapter.parse(parser, 'fixture', [
      'run',
      'input.txt',
      '--count',
      '3',
      '--tag',
      'first',
      '--tag',
      'second',
      '--label',
      'release',
      '--verbose',
    ]),
    {
      kind: 'run',
      input: 'input.txt',
      count: 3,
      tags: ['first', 'second'],
      label: 'release',
      verbose: true,
    },
  )
})

test('Optique adapter exits successfully after displaying help', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { flag, parse } from ${JSON.stringify(new URL(`file://${helper}`).href)}; parse(flag('--verbose'), 'fixture', ['--help'])`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Usage:/u)
})
