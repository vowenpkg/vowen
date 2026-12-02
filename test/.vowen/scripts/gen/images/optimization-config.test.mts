import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  IMAGE_OPTIMIZATION_CONFIG,
  imageAssetPaths,
  parseImageOptimizationConfig,
  validateImageIgnores,
} from '../../../../../.vowen/scripts/gen/images/optimization-config.mts'

test('imageAssetPaths selects every supported image format', () => {
  assert.deepEqual(
    imageAssetPaths(['a.png', 'b.JPG', 'c.jpeg', 'd.svg', 'e.webp', 'f.jxl']),
    ['a.png', 'b.JPG', 'c.jpeg', 'd.svg', 'f.jxl'],
  )
})

test('parseImageOptimizationConfig accepts justified repository paths', () => {
  assert.deepEqual(
    parseImageOptimizationConfig(
      JSON.stringify({
        $schema: './image-optimization.schema.json',
        ignores: [
          {
            path: 'assets/logo.svg',
            reason: 'SVGO changes the rendered path edges.',
          },
        ],
      }),
    ),
    {
      ignores: [
        {
          path: 'assets/logo.svg',
          reason: 'SVGO changes the rendered path edges.',
        },
      ],
    },
  )
})

test('parseImageOptimizationConfig rejects malformed, unsafe, and duplicate entries', () => {
  for (const entry of [
    { path: '../logo.png', reason: 'This is a long enough reason.' },
    { path: '/logo.png', reason: 'This is a long enough reason.' },
    { path: 'C:/logo.png', reason: 'This is a long enough reason.' },
    { path: 'logo.webp', reason: 'This is a long enough reason.' },
    { path: 'logo.png', reason: 'too short' },
    {
      path: 'logo.png',
      reason: 'A sufficiently specific reason.',
      extra: true,
    },
  ]) {
    assert.throws(() =>
      parseImageOptimizationConfig(JSON.stringify({ ignores: [entry] })),
    )
  }
  assert.throws(() =>
    parseImageOptimizationConfig(JSON.stringify({ ignores: [], extra: true })),
  )
  assert.throws(() =>
    parseImageOptimizationConfig(
      JSON.stringify({
        ignores: [
          { path: 'logo.png', reason: 'A sufficiently specific reason.' },
          {
            path: 'logo.png',
            reason: 'A second sufficiently specific reason.',
          },
        ],
      }),
    ),
  )
})

test('validateImageIgnores detects removed paths and accepts present assets', () => {
  const ignores = [
    {
      path: 'assets/logo.png',
      reason: 'Exact palette shifts when recompressed.',
    },
  ]
  assert.deepEqual(
    validateImageIgnores(ignores, ['assets/logo.png'], () => true),
    [],
  )
  assert.deepEqual(
    validateImageIgnores(ignores, [], () => false),
    ['Stale image ignore: assets/logo.png'],
  )
})

test('parseImageOptimizationConfig rejects non-objects, bad $schema, missing fields, and invalid paths', () => {
  assert.equal(IMAGE_OPTIMIZATION_CONFIG, '.config/image-optimization.json')
  for (const raw of [
    'null',
    '[]',
    '"string"',
    JSON.stringify({}),
    JSON.stringify({ ignores: 'not-an-array' }),
    JSON.stringify({ $schema: 123, ignores: [] }),
  ]) {
    assert.throws(() => parseImageOptimizationConfig(raw))
  }

  for (const entry of [
    null,
    [],
    'entry',
    { path: 'logo.png' },
    { reason: 'A sufficiently specific reason.' },
    { path: 123, reason: 'A sufficiently specific reason.' },
    { path: '', reason: 'A sufficiently specific reason.' },
    { path: 'assets\\logo.png', reason: 'A sufficiently specific reason.' },
    { path: 'assets//logo.png', reason: 'A sufficiently specific reason.' },
    { path: 'assets/./logo.png', reason: 'A sufficiently specific reason.' },
    { path: 'logo.png', reason: 123 },
  ]) {
    assert.throws(() =>
      parseImageOptimizationConfig(JSON.stringify({ ignores: [entry] })),
    )
  }

  assert.deepEqual(
    parseImageOptimizationConfig(
      JSON.stringify({
        ignores: [
          {
            path: 'assets/logo.png',
            reason: '   Needs exact pixel alignment.   ',
          },
        ],
      }),
    ),
    {
      ignores: [
        {
          path: 'assets/logo.png',
          reason: 'Needs exact pixel alignment.',
        },
      ],
    },
  )
})

test('validateImageIgnores uses default lstatSync check when exists is omitted', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opt-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const presentFile = path.join(dir, 'present.png')
  writeFileSync(presentFile, 'png')
  const subDir = path.join(dir, 'folder.png')
  const missingFile = path.join(dir, 'missing.png')
  writeFileSync(path.join(dir, 'other.txt'), 'txt')
  // Create a directory named folder.png to cover lstatSync().isFile() === false
  // and missingFile to cover lstatSync throwing ENOENT.
  mkdirSync(subDir)

  const ignores = [
    { path: presentFile, reason: 'Real file exists on disk.' },
    { path: subDir, reason: 'Directory is not a regular file.' },
    { path: missingFile, reason: 'Deleted file triggers lstatSync catch.' },
  ]
  assert.deepEqual(
    validateImageIgnores(ignores, [presentFile, subDir, missingFile]),
    [`Stale image ignore: ${subDir}`, `Stale image ignore: ${missingFile}`],
  )
})
