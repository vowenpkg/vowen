import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { POINTER_BODY } from '../../../../../.vowen/scripts/gen/harness-adapters/catalog.mts'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/gen/harness-adapters/rule-file-migration.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.ruleFileMigration.fsMocks')

interface FsMockState {
  renameSync: typeof renameSync
}

const fsState: FsMockState = {
  renameSync,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = fsState

const FS_PROXY_URL = `data:text/javascript,${encodeURIComponent(`
import {
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync as realRenameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.ruleFileMigration.fsMocks')]
export { lstatSync, readFileSync, readlinkSync, unlinkSync, writeFileSync }
export function renameSync(...args) {
  return state.renameSync(...args)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:fs') {
      return { shortCircuit: true, url: FS_PROXY_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { LEGACY_RULE_FILE, RULE_FILE, isGeneratedRuleBody, migrateRuleFile } =
  await import('../../../../../.vowen/scripts/gen/harness-adapters/rule-file-migration.mts')

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rule-migration-'))
  t.after(() => {
    fsState.renameSync = renameSync
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: dir,
  })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir })
}

function commitAll(dir: string, message: string): void {
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync(
    'git',
    ['commit', '--no-gpg-sign', '--allow-empty', '-m', message],
    { cwd: dir },
  )
}

test('rule-file-migration constants match expected filenames', () => {
  assert.equal(LEGACY_RULE_FILE, 'CLAUDE.md')
  assert.equal(RULE_FILE, 'AGENTS.md')
})

test('isGeneratedRuleBody classifies pointers, marker blocks, authored text, and ambiguous markers', () => {
  const oldBody = POINTER_BODY.slice('# Engineering rules\n\n'.length)

  assert.equal(isGeneratedRuleBody(POINTER_BODY), true)
  assert.equal(isGeneratedRuleBody(`${POINTER_BODY}\n@AGENTS.md\n`), true)
  assert.equal(isGeneratedRuleBody(oldBody), true)
  assert.equal(isGeneratedRuleBody(`${oldBody}\n@AGENTS.md\n`), true)
  assert.equal(isGeneratedRuleBody(POINTER_BODY.replaceAll('\n', '\r\n')), true)

  assert.equal(
    isGeneratedRuleBody(
      `${POINTER_BODY}\n<!-- <vowen> -->\nmanaged content\n<!-- </vowen> -->\n`,
    ),
    true,
  )
  assert.equal(
    isGeneratedRuleBody(
      `${oldBody}\n<!-- BEGIN <vowen-canonical> -->\nmanaged\n<!-- END </vowen-canonical> -->\n`,
    ),
    true,
  )

  assert.equal(isGeneratedRuleBody('# Authored rules\n\nDo good.\n'), false)
  assert.equal(
    isGeneratedRuleBody(`${POINTER_BODY}\nExtra authored note\n`),
    false,
  )
  assert.equal(
    isGeneratedRuleBody(
      `${POINTER_BODY}\nExtra authored\n<!-- <vowen> -->\nmanaged\n<!-- </vowen> -->\n`,
    ),
    false,
  )

  for (const ambiguous of [
    `${POINTER_BODY}\n<!-- <vowen> -->\n`,
    `${POINTER_BODY}\n<!-- <vowen> -->\n<!-- </vowen-canonical> -->\n`,
    `${POINTER_BODY}\n<!-- </vowen> -->\n<!-- <vowen> -->\n`,
    `${POINTER_BODY}\n<!-- <vowen -->\n<!-- </vowen> -->\n`,
  ]) {
    assert.throws(
      () => isGeneratedRuleBody(ambiguous),
      /ambiguous vowen markers/u,
    )
  }
})

test('migrateRuleFile skips preserved paths and handles missing or authored AGENTS.md', t => {
  const dir = makeTempDir(t)
  writeFileSync(path.join(dir, LEGACY_RULE_FILE), '# Legacy\n', 'utf8')

  assert.equal(
    migrateRuleFile(dir, { preservedPaths: new Set([LEGACY_RULE_FILE]) }),
    false,
  )
  assert.equal(
    migrateRuleFile(dir, { preservedPaths: new Set([RULE_FILE]) }),
    false,
  )
  assert.equal(existsSync(path.join(dir, RULE_FILE)), false)

  const emptyDir = makeTempDir(t)
  assert.equal(migrateRuleFile(emptyDir), false)

  const authoredAgentsDir = makeTempDir(t)
  writeFileSync(path.join(authoredAgentsDir, RULE_FILE), '# Authored\n', 'utf8')
  writeFileSync(
    path.join(authoredAgentsDir, LEGACY_RULE_FILE),
    '# Legacy\n',
    'utf8',
  )
  assert.equal(migrateRuleFile(authoredAgentsDir), false)
  assert.equal(
    readFileSync(path.join(authoredAgentsDir, RULE_FILE), 'utf8'),
    '# Authored\n',
  )
})

test('migrateRuleFile validates file types, symlinks, and empty legacy files', t => {
  const badAgentsDir = makeTempDir(t)
  mkdirSync(path.join(badAgentsDir, RULE_FILE))
  assert.throws(() => migrateRuleFile(badAgentsDir), /expected a regular file/u)

  const badSymlinkDir = makeTempDir(t)
  symlinkSync('OTHER.md', path.join(badSymlinkDir, RULE_FILE))
  assert.throws(
    () => migrateRuleFile(badSymlinkDir),
    /unexpected symlink target/u,
  )

  const missingLegacyDir = makeTempDir(t)
  symlinkSync(LEGACY_RULE_FILE, path.join(missingLegacyDir, RULE_FILE))
  assert.throws(
    () => migrateRuleFile(missingLegacyDir),
    /expected a regular authored file/u,
  )

  const dirLegacyDir = makeTempDir(t)
  mkdirSync(path.join(dirLegacyDir, LEGACY_RULE_FILE))
  assert.throws(
    () => migrateRuleFile(dirLegacyDir),
    /expected a regular authored file/u,
  )

  const emptyLegacyDir = makeTempDir(t)
  writeFileSync(path.join(emptyLegacyDir, LEGACY_RULE_FILE), '   \n', 'utf8')
  assert.throws(() => migrateRuleFile(emptyLegacyDir), /the file is empty/u)
})

test('migrateRuleFile renames authored CLAUDE.md when AGENTS.md is absent, generated, or a legacy symlink', t => {
  const absentDir = makeTempDir(t)
  writeFileSync(
    path.join(absentDir, LEGACY_RULE_FILE),
    '# Authored legacy\n',
    'utf8',
  )
  assert.equal(migrateRuleFile(absentDir), true)
  assert.equal(existsSync(path.join(absentDir, LEGACY_RULE_FILE)), false)
  assert.equal(
    readFileSync(path.join(absentDir, RULE_FILE), 'utf8'),
    '# Authored legacy\n',
  )

  const symlinkDir = makeTempDir(t)
  writeFileSync(
    path.join(symlinkDir, LEGACY_RULE_FILE),
    '# Authored via dot-slash symlink\n',
    'utf8',
  )
  symlinkSync(`./${LEGACY_RULE_FILE}`, path.join(symlinkDir, RULE_FILE))
  assert.equal(migrateRuleFile(symlinkDir), true)
  assert.equal(
    readFileSync(path.join(symlinkDir, RULE_FILE), 'utf8'),
    '# Authored via dot-slash symlink\n',
  )

  const generatedAgentsDir = makeTempDir(t)
  writeFileSync(path.join(generatedAgentsDir, RULE_FILE), POINTER_BODY, 'utf8')
  writeFileSync(
    path.join(generatedAgentsDir, LEGACY_RULE_FILE),
    '# Authored replacement\n',
    'utf8',
  )
  assert.equal(migrateRuleFile(generatedAgentsDir), true)
  assert.equal(
    readFileSync(path.join(generatedAgentsDir, RULE_FILE), 'utf8'),
    '# Authored replacement\n',
  )
})

test('migrateRuleFile recovers authored CLAUDE.md from git history and cleans up temporary file on rename error', t => {
  const repoDir = makeTempDir(t)
  initGitRepo(repoDir)
  writeFileSync(
    path.join(repoDir, LEGACY_RULE_FILE),
    '# Authored in commit 1\n',
    'utf8',
  )
  commitAll(repoDir, 'commit 1: authored')

  writeFileSync(
    path.join(repoDir, LEGACY_RULE_FILE),
    `${POINTER_BODY}\n@AGENTS.md\n`,
    'utf8',
  )
  commitAll(repoDir, 'commit 2: generated pointer')

  assert.equal(migrateRuleFile(repoDir), true)
  assert.equal(
    readFileSync(path.join(repoDir, RULE_FILE), 'utf8'),
    '# Authored in commit 1\n',
  )

  const missingHeadLegacy = makeTempDir(t)
  initGitRepo(missingHeadLegacy)
  writeFileSync(path.join(missingHeadLegacy, 'README.md'), 'hi\n', 'utf8')
  commitAll(missingHeadLegacy, 'initial without CLAUDE.md')
  writeFileSync(
    path.join(missingHeadLegacy, LEGACY_RULE_FILE),
    POINTER_BODY,
    'utf8',
  )
  assert.throws(
    () => migrateRuleFile(missingHeadLegacy),
    /HEAD:CLAUDE\.md is not a regular tracked file/u,
  )

  const noAuthoredInHistory = makeTempDir(t)
  initGitRepo(noAuthoredInHistory)
  writeFileSync(
    path.join(noAuthoredInHistory, LEGACY_RULE_FILE),
    POINTER_BODY,
    'utf8',
  )
  commitAll(noAuthoredInHistory, 'generated only')
  assert.throws(
    () => migrateRuleFile(noAuthoredInHistory),
    /contain no authored CLAUDE\.md/u,
  )

  rmSync(path.join(repoDir, RULE_FILE))
  fsState.renameSync = () => {
    throw new Error('simulated rename failure')
  }
  assert.throws(() => migrateRuleFile(repoDir), /simulated rename failure/u)
  const leftoverTemps = readdirSync(repoDir).filter(name =>
    name.endsWith('.tmp'),
  )
  assert.deepEqual(leftoverTemps, [])
})
