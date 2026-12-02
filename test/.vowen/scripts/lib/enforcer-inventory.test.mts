import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectHookEnforcers,
  collectLintRules,
  collectScriptPaths,
  collectVowenDocs,
} from '../../../../.vowen/scripts/lib/enforcer-inventory.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'enforcer-inventory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('collectHookEnforcers discovers index.mts and install.mts hooks across vowen and repo tiers', t => {
  const root = makeTempRepo(t)
  assert.deepEqual([...collectHookEnforcers(root)], [])

  const vowenHooks = path.join(root, '.claude', 'hooks', 'vowen')
  const repoHooks = path.join(root, '.claude', 'hooks', 'repo')

  mkdirSync(path.join(vowenHooks, '_shared'), { recursive: true })
  writeFileSync(path.join(vowenHooks, '_shared', 'index.mts'), '')

  mkdirSync(path.join(vowenHooks, '.hidden-hook'), { recursive: true })
  writeFileSync(path.join(vowenHooks, '.hidden-hook', 'index.mts'), '')

  mkdirSync(path.join(vowenHooks, 'guard-a'), { recursive: true })
  writeFileSync(path.join(vowenHooks, 'guard-a', 'index.mts'), '')

  mkdirSync(path.join(vowenHooks, 'readme-only'), { recursive: true })
  writeFileSync(path.join(vowenHooks, 'readme-only', 'README.md'), '')

  writeFileSync(path.join(vowenHooks, 'not-a-dir.mts'), '')

  mkdirSync(path.join(repoHooks, 'installer-b'), { recursive: true })
  writeFileSync(path.join(repoHooks, 'installer-b', 'install.mts'), '')

  assert.deepEqual([...collectHookEnforcers(root)].toSorted(), [
    'guard-a',
    'installer-b',
  ])
})

test('collectLintRules returns empty sets when plugin dir and config are missing or invalid', t => {
  const root = makeTempRepo(t)

  const empty = collectLintRules(root)
  assert.deepEqual([...empty.socketRules], [])
  assert.deepEqual([...empty.tsRules], [])

  mkdirSync(path.join(root, '.config'), { recursive: true })
  writeFileSync(path.join(root, '.config', 'oxlintrc.json'), '{bad json')

  const invalidJson = collectLintRules(root)
  assert.deepEqual([...invalidJson.tsRules], [])
})

test('collectLintRules collects socket rule directories and typescript rules from oxlintrc.json', t => {
  const root = makeTempRepo(t)
  const rulesDir = path.join(root, '.config', 'oxlint-plugin', 'vowen')

  mkdirSync(path.join(rulesDir, 'prefer-async-spawn'), { recursive: true })
  mkdirSync(path.join(rulesDir, 'no-force-delete'), { recursive: true })
  mkdirSync(path.join(rulesDir, '.hidden-rule'), { recursive: true })
  writeFileSync(path.join(rulesDir, 'index.mts'), '')

  writeFileSync(
    path.join(root, '.config', 'oxlintrc.json'),
    JSON.stringify({
      rules: {
        'eslint/curly': 'error',
        'typescript/consistent-type-imports': 'error',
        'typescript/no-explicit-any': 'error',
        'vowen/no-force-delete': 'error',
      },
    }),
  )

  const inventory = collectLintRules(root)
  assert.deepEqual([...inventory.socketRules].toSorted(), [
    'no-force-delete',
    'prefer-async-spawn',
  ])
  assert.deepEqual([...inventory.tsRules].toSorted(), [
    'consistent-type-imports',
    'no-explicit-any',
  ])

  writeFileSync(path.join(root, '.config', 'oxlintrc.json'), JSON.stringify({}))
  assert.deepEqual([...collectLintRules(root).tsRules], [])
})

test('collectScriptPaths walks scripts/vowen and scripts/repo, skipping node_modules, dotfiles, and broken symlinks', t => {
  const root = makeTempRepo(t)
  assert.deepEqual([...collectScriptPaths(root)], [])

  const vowenScripts = path.join(root, 'scripts', 'vowen')
  const repoScripts = path.join(root, 'scripts', 'repo')

  mkdirSync(path.join(vowenScripts, 'check'), { recursive: true })
  mkdirSync(path.join(vowenScripts, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(path.join(vowenScripts, '.hidden'), { recursive: true })
  mkdirSync(repoScripts, { recursive: true })

  writeFileSync(path.join(vowenScripts, 'check', 'gate.mts'), '')
  writeFileSync(path.join(vowenScripts, 'check', 'readme.md'), '')
  writeFileSync(path.join(vowenScripts, 'node_modules', 'pkg', 'dep.mts'), '')
  writeFileSync(path.join(vowenScripts, '.hidden', 'secret.mts'), '')
  writeFileSync(path.join(repoScripts, 'sync-vowen.mts'), '')
  symlinkSync(
    path.join(vowenScripts, 'does-not-exist.mts'),
    path.join(vowenScripts, 'broken-link.mts'),
  )

  assert.deepEqual([...collectScriptPaths(root)].toSorted(), [
    'repo/sync-vowen.mts',
    'vowen/check/gate.mts',
  ])
})

test('collectVowenDocs lists markdown files directly under docs/vowen/agents.md', t => {
  const root = makeTempRepo(t)
  assert.deepEqual(collectVowenDocs(root), [])

  const docsDir = path.join(root, 'docs', 'vowen', 'agents.md')
  mkdirSync(path.join(docsDir, 'nested'), { recursive: true })
  writeFileSync(path.join(docsDir, 'alpha.md'), '')
  writeFileSync(path.join(docsDir, 'beta.md'), '')
  writeFileSync(path.join(docsDir, 'notes.txt'), '')
  writeFileSync(path.join(docsDir, 'nested', 'ignored.md'), '')

  assert.deepEqual(collectVowenDocs(root).toSorted(), [
    path.join(docsDir, 'alpha.md'),
    path.join(docsDir, 'beta.md'),
  ])
})
