import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { glob, globSync } from '../../../.vowen/scripts/globs/match.mts'
import { envAsString } from '../../../.vowen/scripts/env/string.mts'
import { escapeRegExp } from '../../../.vowen/scripts/regexps/escape.mts'
import {
  compareStr,
  compareStrLengthDesc,
} from '../../../.vowen/scripts/sorts/strings.mts'

test('glob native and fallback paths agree on files and trailing-slash ignores', async () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'vowen-globs-'))
  try {
    mkdirSync(path.join(cwd, 'src'))
    mkdirSync(path.join(cwd, 'dist'))
    for (const file of [
      'src/a.ts',
      'src/b.js',
      'dist/ignored.ts',
      '.hidden.ts',
    ]) {
      writeFileSync(path.join(cwd, file), '')
    }
    const ignore = ['**/dist/']
    for (const options of [
      { cwd, ignore },
      { cwd, ignore, onlyFiles: true },
    ]) {
      assert.deepEqual(globSync('**/*', options).toSorted(), [
        'src/a.ts',
        'src/b.js',
      ])
      assert.deepEqual((await glob('**/*', options)).toSorted(), [
        'src/a.ts',
        'src/b.js',
      ])
    }
    assert.deepEqual(ignore, ['**/dist/'])
    assert.deepEqual(
      globSync('**/*.ts', { cwd, dot: true, ignore }).toSorted(),
      ['.hidden.ts', 'src/a.ts'],
    )
    assert.deepEqual(
      await glob('**/*.{js,ts}', { cwd, absolute: true, ignore }),
      [path.join(cwd, 'src/a.ts'), path.join(cwd, 'src/b.js')],
    )
    assert.deepEqual(globSync('*', { cwd, onlyDirectories: true }).toSorted(), [
      'dist',
      'src',
    ])
    assert.deepEqual(await glob('missing-*', { cwd }), [])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('environment strings preserve default and trimming semantics', () => {
  assert.equal(
    envAsString(undefined, { defaultValue: ' fallback ' }),
    'fallback',
  )
  assert.equal(
    envAsString(null, { defaultValue: ' fallback ', trim: false }),
    ' fallback ',
  )
  assert.equal(envAsString(''), '')
  assert.equal(envAsString(' value ', { trim: false }), ' value ')
  assert.equal(envAsString(false), 'false')
  assert.equal(envAsString(0), '0')
})

test('escaping and sort comparators preserve literal matching and ordering', () => {
  for (const input of [
    'a-z',
    '[a]+(b)?',
    '1foo',
    '\\n',
    'white space',
    '\ud800',
  ]) {
    assert.equal(new RegExp(`^${escapeRegExp(input)}$`, 'u').test(input), true)
  }
  assert.deepEqual(['b', 'a', 'A'].toSorted(compareStr), ['A', 'a', 'b'])
  assert.deepEqual(['qodo-ai', 'qodo-ai-bot'].toSorted(compareStrLengthDesc), [
    'qodo-ai-bot',
    'qodo-ai',
  ])
})
