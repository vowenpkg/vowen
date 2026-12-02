import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkLockstep,
  runCheckLockstepCli,
  validateLockstepText,
} from '../../../../packages/check/codify/check-lockstep.mts'

test('validateLockstepText enforces valid JSON, valid statuses, and rejected opt-out invariants', () => {
  const ok = validateLockstepText(
    '.vowen/lockstep.json',
    JSON.stringify({
      entries: [
        { id: 'feat-1', status: 'implemented' },
        { id: 'feat-2', category: 'rejected', status: 'opt-out' },
      ],
    }),
  )
  assert.equal(ok.checkedRows, 2)
  assert.deepEqual(ok.violations, [])

  const badJson = validateLockstepText('.vowen/lockstep.json', '{oops')
  assert.equal(badJson.violations[0]?.rule, 'invalid-lockstep-json')

  const badRoot = validateLockstepText('.vowen/lockstep.json', '42')
  assert.equal(badRoot.violations[0]?.rule, 'invalid-lockstep-json')

  assert.equal(
    validateLockstepText('.vowen/lockstep.json', '{}').checkedRows,
    0,
  )
  assert.equal(
    validateLockstepText('.vowen/lockstep.json', '[123]').checkedRows,
    0,
  )

  const badRows = validateLockstepText(
    '.vowen/lockstep/api.json',
    JSON.stringify([
      { name: 'weird', status: 'maybe-someday' },
      { status: 'nope' },
      { id: 'nostatus' },
      { id: 'reintroduced', category: 'rejected', status: 'implemented' },
    ]),
  )
  assert.deepEqual(
    badRows.violations.map(v => v.rule),
    [
      'invalid-lockstep-status',
      'invalid-lockstep-status',
      'rejected-row-reintroduced',
    ],
  )
})

test('checkLockstep scans .vowen/lockstep.json and .vowen/lockstep/*.json', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-check-'))
  try {
    assert.equal(checkLockstep(root).checkedFiles, 0)
    assert.equal(runCheckLockstepCli([], root), 0)
    assert.equal(runCheckLockstepCli(['--json'], root), 0)

    mkdirSync(path.join(root, '.vowen/lockstep'), { recursive: true })
    writeFileSync(
      path.join(root, '.vowen/lockstep.json'),
      JSON.stringify({ rows: [{ id: 'a', status: 'implemented' }] }),
    )
    writeFileSync(
      path.join(root, '.vowen/lockstep/cli.json'),
      JSON.stringify({
        entries: [{ id: 'b', category: 'rejected', status: 'implemented' }],
      }),
    )
    const bad = checkLockstep(root)
    assert.equal(bad.ok, false)
    assert.equal(bad.checkedFiles, 2)
    assert.equal(bad.violations[0]?.rule, 'rejected-row-reintroduced')
    assert.equal(runCheckLockstepCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-lockstep.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkLockstep().ok, true)
})

test('checkLockstep flags drift between mirrored node-security-bot workflows', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-mirror-'))
  try {
    mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
    mkdirSync(path.join(root, 'packages/ship/github/workflows'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, '.github/workflows/node-security-bot.yml'),
      'name: Node Security Bot\n',
    )
    writeFileSync(
      path.join(root, 'packages/ship/github/workflows/node-security-bot.yml'),
      'name: Node Security Bot\n',
    )
    assert.equal(checkLockstep(root).ok, true)

    writeFileSync(
      path.join(root, 'packages/ship/github/workflows/node-security-bot.yml'),
      'name: Drifted Workflow\n',
    )
    const drifted = checkLockstep(root)
    assert.equal(drifted.ok, false)
    assert.equal(drifted.violations[0]?.rule, 'lockstep-mirror-drift')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
