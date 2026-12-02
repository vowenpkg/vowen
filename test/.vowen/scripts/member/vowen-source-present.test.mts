import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  hasOxlintRuleSource,
  hasVowenHookSource,
} from '../../../../.vowen/scripts/member/vowen-source-present.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-source-present-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('hasVowenHookSource returns false when source roots are absent or only contain non-source entries', t => {
  const repoRoot = makeTempRepo(t)
  assert.equal(hasVowenHookSource(repoRoot), false)

  const hooksDir = path.join(repoRoot, '.claude', 'hooks', 'vowen')
  mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
  writeFileSync(path.join(hooksDir, '_shared', 'index.mts'), '')
  mkdirSync(path.join(hooksDir, 'empty-hook'), { recursive: true })
  writeFileSync(path.join(hooksDir, 'index.mts'), '')

  assert.equal(hasVowenHookSource(repoRoot), false)
  assert.equal(
    hasVowenHookSource(repoRoot, path.join(repoRoot, 'nonexistent-hooks')),
    false,
  )
  assert.equal(hasVowenHookSource(repoRoot, hooksDir), false)
})

test('hasVowenHookSource detects source under explicit hooksRoot, .claude/hooks/vowen, or catalog fallback', t => {
  const repoWithClaude = makeTempRepo(t)
  const claudeHook = path.join(
    repoWithClaude,
    '.claude',
    'hooks',
    'vowen',
    'my-guard',
  )
  mkdirSync(claudeHook, { recursive: true })
  writeFileSync(path.join(claudeHook, 'index.mts'), '')
  assert.equal(hasVowenHookSource(repoWithClaude), true)

  const repoWithCatalog = makeTempRepo(t)
  const catalogHook = path.join(
    repoWithCatalog,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
    'catalog-guard',
  )
  mkdirSync(catalogHook, { recursive: true })
  writeFileSync(path.join(catalogHook, 'index.mts'), '')
  assert.equal(hasVowenHookSource(repoWithCatalog), true)

  const customHooksRoot = path.join(repoWithCatalog, 'custom-hooks')
  mkdirSync(path.join(customHooksRoot, 'custom-guard'), { recursive: true })
  writeFileSync(path.join(customHooksRoot, 'custom-guard', 'index.mts'), '')
  assert.equal(hasVowenHookSource(repoWithCatalog, customHooksRoot), true)
})

test('hasOxlintRuleSource checks .config/vowen/oxlint-plugin/vowen for <rule>/index.mts dirs', t => {
  const repoRoot = makeTempRepo(t)
  assert.equal(hasOxlintRuleSource(repoRoot), false)

  const rulesRoot = path.join(
    repoRoot,
    '.config',
    'vowen',
    'oxlint-plugin',
    'vowen',
  )
  mkdirSync(path.join(rulesRoot, '_shared'), { recursive: true })
  writeFileSync(path.join(rulesRoot, '_shared', 'index.mts'), '')
  mkdirSync(path.join(rulesRoot, 'rule-without-index'), { recursive: true })
  assert.equal(hasOxlintRuleSource(repoRoot), false)

  mkdirSync(path.join(rulesRoot, 'no-foo'), { recursive: true })
  writeFileSync(path.join(rulesRoot, 'no-foo', 'index.mts'), '')
  assert.equal(hasOxlintRuleSource(repoRoot), true)
})
