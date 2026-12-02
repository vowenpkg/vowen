import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isTemplatePayloadPath,
  TEMPLATE_PAYLOAD_DIRS,
  TEMPLATE_PAYLOAD_IGNORES,
  templatePayloadIgnoreArgs,
  templatePayloadLintPaths,
  toIgnorePatternArgs,
} from '../../../../.vowen/scripts/pack/template-payload-scope.mts'

test('TEMPLATE_PAYLOAD_DIRS and TEMPLATE_PAYLOAD_IGNORES expose expected scope entries', () => {
  assert.deepEqual(TEMPLATE_PAYLOAD_DIRS, [
    'template/base/universal/.claude',
    '.config',
    'template/base/universal/.git-hooks',
    '.vowen/scripts',
    'template/base/universal/test/vowen/_shared',
    'template/base/universal/test/vowen/scripts',
  ])
  assert.ok(TEMPLATE_PAYLOAD_IGNORES.includes('**/node_modules'))
  assert.ok(TEMPLATE_PAYLOAD_IGNORES.includes('**/wasm_exec.js'))
  assert.ok(TEMPLATE_PAYLOAD_IGNORES.some(pattern => pattern.startsWith('!')))
})

test('isTemplatePayloadPath matches exact payload dirs, nested paths, and rejects siblings', () => {
  for (const dir of TEMPLATE_PAYLOAD_DIRS) {
    assert.equal(isTemplatePayloadPath(dir), true)
    assert.equal(isTemplatePayloadPath(`${dir}/nested/file.mts`), true)
  }

  assert.equal(isTemplatePayloadPath('./.config/oxlintrc.json'), true)
  assert.equal(
    isTemplatePayloadPath('template\\base\\universal\\.claude\\hooks\\x.mts'),
    true,
  )

  assert.equal(isTemplatePayloadPath('.config-extra/file.mts'), false)
  assert.equal(isTemplatePayloadPath('.vowen/scripts-extra/file.mts'), false)
  assert.equal(isTemplatePayloadPath('src/index.ts'), false)
  assert.equal(isTemplatePayloadPath(''), false)
})

test('templatePayloadLintPaths returns existing payload dirs relative to cwd', t => {
  const prevCwd = process.cwd()
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpl-scope-'))
  t.after(() => {
    process.chdir(prevCwd)
    rmSync(tempDir, { recursive: true, force: true })
  })

  process.chdir(tempDir)
  assert.deepEqual(templatePayloadLintPaths(), [])

  mkdirSync(path.join(tempDir, '.config'), { recursive: true })
  mkdirSync(path.join(tempDir, '.vowen/scripts'), { recursive: true })
  assert.deepEqual(templatePayloadLintPaths(), ['.config', '.vowen/scripts'])
})

test('toIgnorePatternArgs emits CLI ignore-pattern flags and skips invalid or comment entries', () => {
  assert.deepEqual(toIgnorePatternArgs([]), [])
  assert.deepEqual(
    toIgnorePatternArgs([
      null,
      42,
      '',
      '# vowen-canonical-begin',
      '**/node_modules',
      '**/dist/**',
      'vendor/*',
      '**/*.d.ts',
    ]),
    [
      '--ignore-pattern',
      '**/node_modules',
      '--ignore-pattern',
      '**/node_modules/**',
      '--ignore-pattern',
      '**/dist/**',
      '--ignore-pattern',
      'vendor/*',
      '--ignore-pattern',
      '**/*.d.ts',
      '--ignore-pattern',
      '**/*.d.ts/**',
    ],
  )
})

test('toIgnorePatternArgs writes and caches an ignore file when negated patterns are present', t => {
  const uniqueMarker = `unique-${process.pid}-${Date.now()}`
  const patterns: unknown[] = [
    '**/build/**',
    123,
    null,
    `!**/scripts/${uniqueMarker}/**`,
  ]
  const first = toIgnorePatternArgs(patterns)
  assert.equal(first.length, 2)
  assert.equal(first[0], '--ignore-path')
  const ignoreFile = first[1]!
  t.after(() => {
    rmSync(path.dirname(ignoreFile), { recursive: true, force: true })
  })

  assert.equal(path.basename(ignoreFile), '.eslintignore')
  assert.equal(
    readFileSync(ignoreFile, 'utf8'),
    `**/build/**\n!**/scripts/${uniqueMarker}/**\n`,
  )

  const second = toIgnorePatternArgs([...patterns])
  assert.deepEqual(second, first)
})

test('templatePayloadIgnoreArgs returns a cached ignore-path covering TEMPLATE_PAYLOAD_IGNORES', t => {
  const first = templatePayloadIgnoreArgs()
  assert.equal(first.length, 2)
  assert.equal(first[0], '--ignore-path')
  const ignoreFile = first[1]!
  t.after(() => {
    rmSync(path.dirname(ignoreFile), { recursive: true, force: true })
  })

  assert.equal(
    readFileSync(ignoreFile, 'utf8'),
    `${TEMPLATE_PAYLOAD_IGNORES.join('\n')}\n`,
  )
  assert.deepEqual(templatePayloadIgnoreArgs(), first)
})
