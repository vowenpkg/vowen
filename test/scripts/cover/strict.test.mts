import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import {
  createStrictCoverageMirror,
  neutralizeCoverageDirectives,
  restoreCoveragePaths,
} from '../../../scripts/cover/strict.mts'

test('neutralizes a coverage comment without moving source positions', () => {
  const comment = '/* c8 ignore next\r\n */'
  const source = comment + '\nexport const count = 1'
  const actual = neutralizeCoverageDirectives(
    source,
    'fixture.mts',
    (file, input, options) => {
      assert.equal(file, 'fixture.mts')
      assert.equal(input, source)
      assert.equal(options.lang, 'ts')
      return {
        errors: [],
        comments: [
          { start: 0, end: comment.length, value: ' c8 ignore next\r\n ' },
        ],
      }
    },
  )
  assert.equal(
    actual.source,
    comment.replace(/[^\r\n]/g, ' ') + '\nexport const count = 1',
  )
  assert.deepEqual(actual.directives, [
    { start: 0, end: comment.length, directive: 'c8 ignore next' },
  ])
})

test('rejects parse errors and coverage markers left in strings', () => {
  assert.throws(
    () =>
      neutralizeCoverageDirectives('?', 'broken.mjs', () => ({
        errors: ['invalid expression'],
      })),
    /Cannot parse strict coverage source/,
  )
  assert.throws(
    () =>
      neutralizeCoverageDirectives('"c8 ignore start"', 'literal.mjs', () => ({
        errors: [],
        comments: [],
      })),
    /outside comments/,
  )
})

test('requires a parser runtime before copying files', async () => {
  await assert.rejects(
    createStrictCoverageMirror('/repo', '/mirror', undefined),
    /VOWEN_ROLLDOWN_MODULE/,
  )
})

test('restores mirrored report keys and paths while preserving external entries', () => {
  const mirrored = path.resolve('mirror', 'scripts', 'tool.mjs')
  const restored = path.resolve('repo', 'scripts', 'tool.mjs')
  const external = path.resolve('external', 'dependency.mjs')
  const report = {
    [mirrored]: { path: mirrored, s: { 0: 1 } },
    [external]: { path: external, s: { 0: 2 } },
  }
  assert.deepEqual(
    restoreCoveragePaths(report, path.resolve('mirror'), path.resolve('repo')),
    {
      [restored]: { path: restored, s: { 0: 1 } },
      [external]: { path: external, s: { 0: 2 } },
    },
  )
})
