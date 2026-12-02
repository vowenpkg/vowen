import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  assertPluginLoads,
  countRuleDirs,
} from '../../../../.vowen/scripts/lib/oxlint-plugin-loads.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oxlint-plugin-loads-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createSourceRules(
  repoRoot: string,
  ruleNames: readonly string[],
): void {
  const vowenDir = path.join(
    repoRoot,
    '.config',
    'vowen',
    'oxlint-plugin',
    'vowen',
  )
  mkdirSync(vowenDir, { recursive: true })
  for (const name of ruleNames) {
    const ruleDir = path.join(vowenDir, name)
    mkdirSync(ruleDir, { recursive: true })
    writeFileSync(path.join(ruleDir, 'index.mts'), 'export default {}\n')
  }
}

test('countRuleDirs counts only non-underscore directories with index.mts', t => {
  const root = makeTempDir(t)
  assert.equal(countRuleDirs(path.join(root, 'missing')), 0)

  const filePath = path.join(root, 'not-a-dir')
  writeFileSync(filePath, 'plain file\n')
  assert.equal(countRuleDirs(filePath), 0)

  const rulesDir = path.join(root, 'vowen')
  mkdirSync(rulesDir, { recursive: true })
  writeFileSync(path.join(rulesDir, 'README.md'), '# ignore\n')
  mkdirSync(path.join(rulesDir, '_shared'), { recursive: true })
  writeFileSync(path.join(rulesDir, '_shared', 'index.mts'), '')
  mkdirSync(path.join(rulesDir, 'missing-index'), { recursive: true })
  writeFileSync(path.join(rulesDir, 'missing-index', 'helper.mts'), '')
  mkdirSync(path.join(rulesDir, 'rule-one'), { recursive: true })
  writeFileSync(path.join(rulesDir, 'rule-one', 'index.mts'), '')
  mkdirSync(path.join(rulesDir, 'rule-two'), { recursive: true })
  writeFileSync(path.join(rulesDir, 'rule-two', 'index.mts'), '')

  assert.equal(countRuleDirs(rulesDir), 2)
})

test('assertPluginLoads returns no-plugin when neither source nor bundle exists', async t => {
  const root = makeTempDir(t)
  assert.deepEqual(await assertPluginLoads(root), {
    error: undefined,
    expected: 0,
    registered: 0,
    status: 'no-plugin',
  })
})

test('assertPluginLoads verifies source plugin load-threw, empty, count-mismatch, and ok', async t => {
  // 1. Source index throws during import.
  const threwRoot = makeTempDir(t)
  createSourceRules(threwRoot, ['rule-a'])
  writeFileSync(
    path.join(threwRoot, '.config', 'vowen', 'oxlint-plugin', 'index.mts'),
    'throw new Error("broken transitive import")\n',
  )
  const threwRes = await assertPluginLoads(threwRoot)
  assert.equal(threwRes.status, 'load-threw')
  assert.equal(threwRes.expected, 1)
  assert.equal(threwRes.registered, 0)
  assert.match(threwRes.error ?? '', /broken transitive import/)

  // 2. Source index exports no rules.
  const emptyRoot = makeTempDir(t)
  createSourceRules(emptyRoot, ['rule-a'])
  writeFileSync(
    path.join(emptyRoot, '.config', 'vowen', 'oxlint-plugin', 'index.mts'),
    'export default {}\n',
  )
  assert.deepEqual(await assertPluginLoads(emptyRoot), {
    error: undefined,
    expected: 1,
    registered: 0,
    status: 'empty',
  })

  // 3. Source index exports fewer rules than directories present.
  const mismatchRoot = makeTempDir(t)
  createSourceRules(mismatchRoot, ['rule-a', 'rule-b'])
  writeFileSync(
    path.join(mismatchRoot, '.config', 'vowen', 'oxlint-plugin', 'index.mts'),
    'export default { rules: { "rule-a": {} } }\n',
  )
  assert.deepEqual(await assertPluginLoads(mismatchRoot), {
    error: undefined,
    expected: 2,
    registered: 1,
    status: 'count-mismatch',
  })

  // 4. Source index exports matching rule count.
  const okRoot = makeTempDir(t)
  createSourceRules(okRoot, ['rule-a', 'rule-b'])
  writeFileSync(
    path.join(okRoot, '.config', 'vowen', 'oxlint-plugin', 'index.mts'),
    'export default { rules: { "rule-a": {}, "rule-b": {} } }\n',
  )
  assert.deepEqual(await assertPluginLoads(okRoot), {
    error: undefined,
    expected: 2,
    registered: 2,
    status: 'ok',
  })
})

test('assertPluginLoads verifies bundle-only load-threw, empty, and ok', async t => {
  // 1. Bundle throws on import.
  const threwRoot = makeTempDir(t)
  mkdirSync(path.join(threwRoot, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(threwRoot, '.config', 'vowen', 'oxlint-plugin.generated.mjs'),
    'throw new Error("dead bundle")\n',
  )
  const threwRes = await assertPluginLoads(threwRoot)
  assert.equal(threwRes.status, 'load-threw')
  assert.equal(threwRes.expected, 0)
  assert.equal(threwRes.registered, 0)
  assert.match(threwRes.error ?? '', /dead bundle/)

  // 2. Bundle exports empty rules object.
  const emptyRoot = makeTempDir(t)
  mkdirSync(path.join(emptyRoot, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(emptyRoot, '.config', 'vowen', 'oxlint-plugin.generated.mjs'),
    'export default { rules: {} }\n',
  )
  assert.deepEqual(await assertPluginLoads(emptyRoot), {
    error: undefined,
    expected: 0,
    registered: 0,
    status: 'empty',
  })

  // 3. Bundle exports at least one rule.
  const okRoot = makeTempDir(t)
  mkdirSync(path.join(okRoot, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(okRoot, '.config', 'vowen', 'oxlint-plugin.generated.mjs'),
    'export default { rules: { "rule-a": {}, "rule-b": {} } }\n',
  )
  assert.deepEqual(await assertPluginLoads(okRoot), {
    error: undefined,
    expected: 2,
    registered: 2,
    status: 'ok',
  })
})
