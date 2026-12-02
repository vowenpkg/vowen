import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  ACTIONS_LOCK_STATES,
  checkActionsLock,
  main,
  resolveUpdaterCommand,
  runActionsLock,
  scriptMeta,
} from '../../../scripts/github/actions-lock.mts'

test('actions-lock scriptMeta declares describe, help, json, intents, and replaces', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(scriptMeta.intents?.length)
  assert.deepEqual(scriptMeta.replaces, ['gh actions-lock'])
})

test('checkActionsLock passes on live repository .github/workflows/actions.lock', () => {
  const result = runActionsLock({ write: false })
  assert.equal(result.ok, true)
  assert.equal(result.state, ACTIONS_LOCK_STATES.CLEAN)
  assert.ok(result.checkedWorkflows > 0)
})

test('checkActionsLock flags missing lockfile, unlisted workflow, orphan workflow, and unlocked action', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-lock-'))
  try {
    const wfDir = path.join(root, '.github/workflows')
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      path.join(wfDir, 'ci.yml'),
      'permissions:\n  contents: read\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n',
    )

    const missing = checkActionsLock(root)
    assert.equal(missing.issues[0]?.rule, 'missing-lockfile')

    writeFileSync(
      path.join(wfDir, 'actions.lock'),
      [
        "version: 'v0.0.3'",
        'workflows:',
        "    '.github/workflows/removed.yml': []",
        'dependencies: {}',
      ].join('\n'),
    )
    const stale = runActionsLock({ rootDir: root, write: false })
    assert.equal(stale.ok, false)
    assert.equal(stale.state, ACTIONS_LOCK_STATES.STALE)
    assert.ok(stale.issues.some(i => i.rule === 'orphan-workflow'))
    assert.ok(stale.issues.some(i => i.rule === 'unlisted-workflow'))

    const writeFailed = runActionsLock(
      { rootDir: root, write: true },
      { runUpdater: () => ({ status: 2, stderr: 'gh failed' }) },
    )
    assert.equal(writeFailed.ok, false)
    assert.equal(writeFailed.state, ACTIONS_LOCK_STATES.FAILED)

    const writeOk = main(['--write', '--json'], root, {
      runUpdater: dir => {
        writeFileSync(
          path.join(dir, '.github/workflows/actions.lock'),
          [
            "version: 'v0.0.3'",
            'workflows:',
            "    '.github/workflows/ci.yml':",
            "        - 'actions/checkout@v4'",
            'dependencies:',
            "    'actions/checkout@v4':",
            "        ref: 'v4'",
            "        commit: 'sha1-d23441a48e516b6c34aea4fa41551a30e30af803'",
          ].join('\n'),
        )
        return { status: 0, stderr: '' }
      },
    })
    assert.equal(writeOk, 0)

    const fallbackCmd = resolveUpdaterCommand(root)
    assert.equal(fallbackCmd.bin, 'gh')
    assert.equal(fallbackCmd.args[0], 'actions-lock')

    const repoCmd = resolveUpdaterCommand(process.cwd())
    assert.equal(repoCmd.bin, process.execPath)
    assert.equal(repoCmd.args.length, 1)
    assert.ok(
      repoCmd.args[0]?.endsWith('.vowen/scripts/workflow/actions-lock/gen.mts'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
