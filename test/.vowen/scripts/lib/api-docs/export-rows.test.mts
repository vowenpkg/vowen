import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildApiExportRows,
  extractModuleSummary,
  extractModuleWarning,
  groupApiExportRows,
  sortApiGroupKeys,
  TOP_LEVEL_GROUP,
} from '../../../../../.vowen/scripts/lib/api-docs/export-rows.mts'
import type { ApiExportRow } from '../../../../../.vowen/scripts/lib/api-docs/export-rows.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-export-rows-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('extractModuleWarning handles missing files, missing blocks, tags, and truncation', t => {
  const dir = makeTempDir(t)
  assert.equal(extractModuleWarning(path.join(dir, 'missing.ts')), '')

  const noBlock = path.join(dir, 'no-block.ts')
  writeFileSync(noBlock, '// plain comment\nexport const a = 1\n', 'utf8')
  assert.equal(extractModuleWarning(noBlock), '')

  const noTag = path.join(dir, 'no-tag.ts')
  writeFileSync(noTag, '/**\n * @file Just summary.\n */\n', 'utf8')
  assert.equal(extractModuleWarning(noTag), '')

  const withTrailingTag = path.join(dir, 'with-tag.ts')
  writeFileSync(
    withTrailingTag,
    '/**\n * @file Summary.\n * @warning Destroys   state\n * on disk.\n * @see other\n */\n',
    'utf8',
  )
  assert.equal(extractModuleWarning(withTrailingTag), 'Destroys state on disk.')

  const longWarningText = 'w'.repeat(250)
  const longWarning = path.join(dir, 'long-warning.ts')
  writeFileSync(
    longWarning,
    `/**\n * @warning ${longWarningText}\n */\n`,
    'utf8',
  )
  const extractedLong = extractModuleWarning(longWarning)
  assert.equal(extractedLong.length, 220)
  assert.ok(extractedLong.endsWith('…'))
})

test('extractModuleSummary handles @fileoverview, @file, sentences, tags, and truncation', t => {
  const dir = makeTempDir(t)
  assert.equal(extractModuleSummary(path.join(dir, 'missing.ts')), '')

  const noBlock = path.join(dir, 'no-block.ts')
  writeFileSync(noBlock, 'export const x = 1\n', 'utf8')
  assert.equal(extractModuleSummary(noBlock), '')

  const noFileTag = path.join(dir, 'no-file-tag.ts')
  writeFileSync(noFileTag, '/**\n * @param x number\n */\n', 'utf8')
  assert.equal(extractModuleSummary(noFileTag), '')

  const overviewFile = path.join(dir, 'overview.ts')
  writeFileSync(
    overviewFile,
    '/**\n * @fileoverview First sentence here. Second sentence ignored.\n * @see docs\n */\n',
    'utf8',
  )
  assert.equal(extractModuleSummary(overviewFile), 'First sentence here.')

  const shortFileTag = path.join(dir, 'short-file.ts')
  writeFileSync(
    shortFileTag,
    '/**\n * @file Single clause without period\n */\n',
    'utf8',
  )
  assert.equal(
    extractModuleSummary(shortFileTag),
    'Single clause without period',
  )

  const longSummaryText = 's'.repeat(240)
  const longFileTag = path.join(dir, 'long-file.ts')
  writeFileSync(longFileTag, `/**\n * @file ${longSummaryText}\n */\n`, 'utf8')
  const truncated = extractModuleSummary(longFileTag)
  assert.equal(truncated.length, 220)
  assert.ok(truncated.endsWith('...'))
})

test('buildApiExportRows filters non-documentable entries, resolves types/sources, and sorts rows', t => {
  const repoRoot = makeTempDir(t)
  const srcAi = path.join(repoRoot, 'src', 'ai')
  const srcRoot = path.join(repoRoot, 'src')
  mkdirSync(srcAi, { recursive: true })
  writeFileSync(
    path.join(srcAi, 'http.ts'),
    '/**\n * @file HTTP client. Extra.\n * @warning Sends network requests.\n */\n',
    'utf8',
  )
  writeFileSync(
    path.join(srcRoot, 'zebra.ts'),
    '/**\n * @file Zebra module\n */\n',
    'utf8',
  )
  writeFileSync(
    path.join(srcRoot, 'alpha.ts'),
    '/**\n * @file Alpha module.\n */\n',
    'utf8',
  )

  const rows = buildApiExportRows(
    {
      '.': { default: './dist/index.js', types: './dist/index.d.mts' },
      './index': { default: './dist/index.js', types: './dist/index.d.mts' },
      './package.json': './package.json',
      './bare-string': './dist/bare.js',
      './array-val': ['./dist/array.js'],
      './no-default': { types: './dist/no-default.d.mts' },
      './bad-target': { default: './not-in-outdir.js' },
      './zebra': { default: './lib/zebra.cjs' },
      './ai/http': {
        default: './dist/ai/http.js',
        types: './custom/ai/http.d.ts',
      },
      './alpha': { default: './dist/alpha.js' },
    },
    repoRoot,
  )

  assert.deepEqual(
    rows.map(r => r.subpath),
    ['ai/http', 'alpha', 'zebra'],
  )
  assert.deepEqual(rows[0], {
    sourceFile: 'src/ai/http.ts',
    subpath: 'ai/http',
    summary: 'HTTP client.',
    typesPath: './custom/ai/http.d.ts',
    warning: 'Sends network requests.',
  })
  assert.deepEqual(rows[1], {
    sourceFile: 'src/alpha.ts',
    subpath: 'alpha',
    summary: 'Alpha module.',
    typesPath: './dist/alpha.d.mts',
    warning: '',
  })
  assert.deepEqual(rows[2], {
    sourceFile: 'src/zebra.ts',
    subpath: 'zebra',
    summary: 'Zebra module',
    typesPath: './lib/zebra.d.cts',
    warning: '',
  })
})

test('groupApiExportRows and sortApiGroupKeys bucket subpaths with Top-level first', () => {
  const rows: ApiExportRow[] = [
    {
      sourceFile: 'src/zeta.ts',
      subpath: 'zeta',
      summary: '',
      typesPath: './dist/zeta.d.mts',
      warning: '',
    },
    {
      sourceFile: 'src/ai/http.ts',
      subpath: 'ai/http',
      summary: '',
      typesPath: './dist/ai/http.d.mts',
      warning: '',
    },
    {
      sourceFile: 'src/ai/client.ts',
      subpath: 'ai/client',
      summary: '',
      typesPath: './dist/ai/client.d.mts',
      warning: '',
    },
    {
      sourceFile: 'src/fs/safe.ts',
      subpath: 'fs\\safe',
      summary: '',
      typesPath: './dist/fs/safe.d.mts',
      warning: '',
    },
  ]

  const groups = groupApiExportRows(rows)
  assert.equal(groups.get(TOP_LEVEL_GROUP)?.length, 1)
  assert.equal(groups.get('ai/')?.length, 2)
  assert.equal(groups.get('fs/')?.length, 1)

  const reordered = new Map<string, ApiExportRow[]>([
    ['fs/', groups.get('fs/')!],
    [TOP_LEVEL_GROUP, groups.get(TOP_LEVEL_GROUP)!],
    ['ai/', groups.get('ai/')!],
  ])
  assert.deepEqual(sortApiGroupKeys(reordered), [TOP_LEVEL_GROUP, 'ai/', 'fs/'])
})
