import { expect, it } from 'vitest'
import {
  findTypesForSubpath,
  getExportFilePaths,
  getSubpaths,
  isConditionalExports,
  isSubpathExports,
  resolvePackageJsonEntryExports,
} from '../../../packages/pasta/src/packages/exports.mts'
import {
  closeUnbalancedJson,
  extractFencedBody,
  findCanonicalKey,
  normalizeKeys,
  normalizeJsonPunctuation,
  repairJson,
  stripJsonFence,
} from '../../../packages/pasta/src/ai/json.mts'

it('extracts nested export candidates and ignores nonpaths without mutating caller values', () => {
  const input = {
    '.': {
      import: ['./a.mjs', { node: './b.mjs', ignored: 42 }, null],
      require: './a.mjs',
      unsupported: 42,
    },
    './direct': './direct.mjs',
    ignored: './not-exported.mjs',
    './bare': 'bare-package',
  }
  expect(getExportFilePaths(input)).toEqual([
    './a.mjs',
    './b.mjs',
    './direct.mjs',
  ])
  expect(getSubpaths(input)).toEqual(['.', './direct', './bare'])
  expect(input['.'].import[0]).toBe('./a.mjs')
  expect(getExportFilePaths(null)).toEqual([])
  expect(getSubpaths(null)).toEqual([])
})

it('finds declarations in nested array and object conditions and stops at missing exports', () => {
  const input = {
    '.': [
      { import: './index.mjs', types: './index.d.mts' },
      false,
      './direct.mjs',
    ],
  }
  expect(findTypesForSubpath(input, './index.mjs')).toBe('./index.d.mts')
  expect(findTypesForSubpath(input, './direct.mjs')).toBeUndefined()
  expect(findTypesForSubpath(input, './missing.mjs')).toBeUndefined()
  expect(findTypesForSubpath([null, false], './missing.mjs')).toBeUndefined()
})

it('rejects cyclic caller export structures using the real traversal limit', () => {
  const cycle: { next?: unknown } = {}
  cycle.next = cycle
  expect(() => findTypesForSubpath(cycle, './never.mjs')).toThrow(
    'Detected infinite loop in entry exports crawl of getTypesForSubpath',
  )
})

it('distinguishes empty, subpath and condition forms while preserving caller identity', () => {
  expect(isConditionalExports({})).toBe(false)
  expect(isConditionalExports({ '': './empty.mjs' })).toBe(true)
  expect(isConditionalExports({ import: './index.mjs' })).toBe(true)
  expect(isConditionalExports({ '.': './index.mjs' })).toBe(false)
  expect(isConditionalExports([])).toBe(false)
  expect(isSubpathExports({ import: './index.mjs' })).toBe(false)
  expect(isSubpathExports({ '.': './index.mjs' })).toBe(true)
  expect(isSubpathExports(null)).toBe(false)
  expect(resolvePackageJsonEntryExports(null)).toBeUndefined()
  expect(resolvePackageJsonEntryExports('./index.mjs')).toEqual({
    '.': './index.mjs',
  })
  const alternatives = ['./index.mjs']
  expect(resolvePackageJsonEntryExports(alternatives)).toEqual({
    '.': alternatives,
  })
  const conditional = { import: './index.mjs' }
  expect(resolvePackageJsonEntryExports(conditional)).toBe(conditional)
  const subpaths = { '.': './index.mjs' }
  expect(resolvePackageJsonEntryExports(subpaths)).toBe(subpaths)
})

it.each([
  ['no object', undefined],
  ['{}', undefined],
  ['{"a":]', undefined],
  ['{"a":"unfinished', undefined],
  ['{"a":[1,2', '{"a":[1,2]}'],
  [
    'prefix {"text":"a\\\"b\\\\c", "nested": {"x":1',
    '{"text":"a\\\"b\\\\c", "nested": {"x":1}}',
  ],
])('closes only incomplete balanced JSON prefixes %s', (input, expected) => {
  expect(closeUnbalancedJson(input)).toBe(expected)
  if (expected !== undefined) {
    expect(() => JSON.parse(expected)).not.toThrow()
  }
})

it.each([
  ['plain', undefined],
  ['```json', undefined],
  ['```json\n{"a":1}\n```', '{"a":1}'],
  ['```{"a":1}```', '{"a":1}'],
  ['```\n1\n```', '1'],
])('extracts the first complete fence from %s', (input, expected) => {
  expect(extractFencedBody(input)).toBe(expected)
  expect(stripJsonFence(`  ${input}  `)).toBe(expected ?? input)
})

it('preserves escaped braces while extracting the first complete object', () => {
  expect(repairJson('no object')).toBe('{}')
  expect(repairJson('prefix {"a":1')).toBe('{}')
  const payload = { text: 'a"}\\b', nested: { a: 1 } }
  const serialized = JSON.stringify(payload)
  expect(JSON.parse(repairJson(`prefix ${serialized} suffix {}`))).toEqual(
    payload,
  )
  expect(normalizeJsonPunctuation('｛“a”：‘b’，；')).toBe('｛"a":\'b\',;')
})

it('canonicalizes nested synonym keys while retaining unknown keys and primitive values', () => {
  const synonyms = { Description: ['summary', 'details'], Count: ['number'] }
  expect(findCanonicalKey('DESCRIPTION', synonyms)).toBe('Description')
  expect(findCanonicalKey('DETAILS', synonyms)).toBe('Description')
  expect(findCanonicalKey('unknown', synonyms)).toBe('unknown')
  const input = {
    summary: [{ NUMBER: 2, other: null }, undefined, false, 'value'],
  }
  expect(normalizeKeys(input, synonyms)).toEqual({
    Description: [{ Count: 2, other: null }, undefined, false, 'value'],
  })
  expect(input).toHaveProperty('summary')
})
