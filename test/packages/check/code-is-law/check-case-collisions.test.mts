import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCaseCollisions,
  findCaseCollisions,
  runCheckCaseCollisionsCli,
} from '../../../../packages/check/code-is-law/check-case-collisions.mts'

test('findCaseCollisions detects case-insensitive filename collisions', () => {
  assert.deepEqual(findCaseCollisions(['src/a.mts', 'src/b.mts']), [])
  const hits = findCaseCollisions(['src/Foo.mts', 'src/foo.mts'])
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.rule, 'case-collision-path')
})

test('checkCaseCollisions runs on temp fixtures, CLI modes, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-casecol-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const x = 1\n')
    assert.equal(runCheckCaseCollisionsCli([], root), 0)
    assert.equal(runCheckCaseCollisionsCli(['--json'], root), 0)
    assert.equal(
      runCheckCaseCollisionsCli([], root, ['src/A.mts', 'src/a.mts']),
      1,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-case-collisions.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkCaseCollisions().ok, true)
})
