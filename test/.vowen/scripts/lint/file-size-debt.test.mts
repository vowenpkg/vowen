import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectSoftFileSizeFindings,
  countLines,
  isFileSizeRuleEnabled,
} from '../../../../.vowen/scripts/lint/file-size-debt.mts'

function repeatLines(count: number, line = 'export const x = 1'): string {
  return Array.from({ length: count }, () => line).join('\n')
}

test('countLines handles empty strings, trailing newlines, and lines without trailing newlines', () => {
  assert.equal(countLines(''), 0)
  assert.equal(countLines('one'), 1)
  assert.equal(countLines('one\n'), 1)
  assert.equal(countLines('one\ntwo'), 2)
  assert.equal(countLines('one\ntwo\n'), 2)
})

test('isFileSizeRuleEnabled disables configured prefixes and enables normal paths', () => {
  assert.equal(isFileSizeRuleEnabled('.config/vowen/oxlintrc.json'), false)
  assert.equal(isFileSizeRuleEnabled('.vowen/scripts/lint/fix.mts'), false)
  assert.equal(
    isFileSizeRuleEnabled('packages/ai/catalog/hooks/foo.mts'),
    false,
  )
  assert.equal(isFileSizeRuleEnabled('src\\app\\index.ts'), true)
  assert.equal(isFileSizeRuleEnabled('./src/app/index.ts'), true)
})

test('collectSoftFileSizeFindings filters disabled, duplicate, lockstep-mirror, short, and hard-limit files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-size-debt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const disabledDir = path.join(dir, '.config')
  const srcDir = path.join(dir, 'src')
  mkdirSync(disabledDir, { recursive: true })
  mkdirSync(srcDir, { recursive: true })

  const disabledFile = path.join(disabledDir, 'exempt.ts')
  const shortFile = path.join(srcDir, 'short.ts')
  const softFile = path.join(srcDir, 'soft.ts')
  const hardFile = path.join(srcDir, 'hard.ts')
  const mirrorFile = path.join(srcDir, 'mirror.ts')

  writeFileSync(disabledFile, repeatLines(600))
  writeFileSync(shortFile, repeatLines(500))
  writeFileSync(softFile, `${repeatLines(501)}\n`)
  writeFileSync(hardFile, repeatLines(1001))
  writeFileSync(
    mirrorFile,
    `// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n${repeatLines(600)}`,
  )

  const originalCwd = process.cwd()
  process.chdir(dir)
  t.after(() => process.chdir(originalCwd))

  const findings = collectSoftFileSizeFindings([
    '.config/exempt.ts',
    'src/short.ts',
    'src/soft.ts',
    './src/soft.ts',
    'src/hard.ts',
    'src/mirror.ts',
  ])

  assert.deepEqual(findings, [{ file: 'src/soft.ts', lines: 501 }])
})
