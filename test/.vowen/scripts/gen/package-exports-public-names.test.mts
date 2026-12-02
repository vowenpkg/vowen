import assert from 'node:assert/strict'
import test from 'node:test'

import { applyPublicNames } from '../../../../.vowen/scripts/gen/package-exports-public-names.mts'
import type { ExportConditions } from '../../../../.vowen/scripts/gen/package-exports.mts'

test('applyPublicNames leaves map untouched when names are omitted or empty', () => {
  const map: Record<string, ExportConditions | string> = {
    './internal': {
      default: './dist/internal.js',
      types: './dist/internal.d.ts',
    },
  }
  applyPublicNames(map)
  applyPublicNames(map, {})
  assert.deepEqual(map, {
    './internal': {
      default: './dist/internal.js',
      types: './dist/internal.d.ts',
    },
  })
})

test('applyPublicNames renames existing subpaths including backslash-form inputs', () => {
  const map: Record<string, ExportConditions | string> = {
    './internal/client': {
      default: './dist/internal/client.js',
      types: './dist/internal/client.d.ts',
    },
    './legacy': './dist/legacy.js',
    './keep': './dist/keep.js',
  }

  applyPublicNames(map, {
    '.\\internal\\client': '.\\client',
    './legacy': './modern',
  })

  assert.deepEqual(map, {
    './client': {
      default: './dist/internal/client.js',
      types: './dist/internal/client.d.ts',
    },
    './modern': './dist/legacy.js',
    './keep': './dist/keep.js',
  })
})

test('applyPublicNames rejects noncanonical subpaths', () => {
  for (const [from, to] of [
    ['internal', './pub'],
    ['./internal/', './pub'],
    ['./a/../internal', './pub'],
    ['./internal', 'pub'],
    ['./internal', './pub//name'],
  ] as const) {
    const map: Record<string, ExportConditions | string> = {
      './internal': './dist/internal.js',
    }
    assert.throws(
      () => applyPublicNames(map, { [from]: to }),
      /noncanonical subpath/u,
    )
  }
})

test('applyPublicNames rejects invalid subpaths with wildcards, control chars, dot segments, or node_modules', () => {
  for (const [from, to] of [
    ['./foo/*', './pub'],
    ['./foo bar', './pub'],
    ['./foo?query', './pub'],
    ['./foo#hash', './pub'],
    ['./foo%20bar', './pub'],
    ['./.', './pub'],
    ['./..', './pub'],
    ['./node_modules/pkg', './pub'],
    ['./a/node_modules', './pub'],
    ['./valid', './pub/*'],
    ['./valid', './node_modules'],
  ] as const) {
    const map: Record<string, ExportConditions | string> = {
      './valid': './dist/valid.js',
    }
    assert.throws(
      () => applyPublicNames(map, { [from]: to }),
      /invalid subpath/u,
    )
  }
})

test('applyPublicNames rejects missing sources, occupied targets, and duplicate sources or targets', () => {
  assert.throws(
    () =>
      applyPublicNames(
        { './present': './dist/present.js' },
        { './missing': './pub' },
      ),
    /missing source/u,
  )

  assert.throws(
    () =>
      applyPublicNames(
        { './a': './dist/a.js', './b': './dist/b.js' },
        { './a': './b' },
      ),
    /occupied target/u,
  )

  assert.throws(
    () =>
      applyPublicNames(
        { './a': './dist/a.js' },
        { './a': './pub-one', '.\\a': './pub-two' },
      ),
    /duplicate source or target/u,
  )

  assert.throws(
    () =>
      applyPublicNames(
        { './a': './dist/a.js', './b': './dist/b.js' },
        { './a': './shared', './b': './shared' },
      ),
    /duplicate source or target/u,
  )
})
