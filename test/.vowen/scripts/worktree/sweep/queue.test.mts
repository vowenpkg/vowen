import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readWorktreeSweepQueue,
  writeWorktreeSweepCursor,
} from '../../../../../.vowen/scripts/worktree/sweep/queue.mts'

test('readWorktreeSweepQueue builds tasks in order when cursor is missing or unknown', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-queue-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cursorPath = path.join(dir, 'cursor.json')

  const missingCursor = await readWorktreeSweepQueue({
    cursorPath,
    paths: ['/wt/a', '/wt/b'],
    targets: ['refs/heads/main', 'refs/heads/next'],
  })
  assert.deepEqual(
    missingCursor.map(task => ({ ...task })),
    [
      { targetRef: 'refs/heads/main', candidatePath: '/wt/a' },
      { targetRef: 'refs/heads/main', candidatePath: '/wt/b' },
      { targetRef: 'refs/heads/next', candidatePath: '/wt/a' },
      { targetRef: 'refs/heads/next', candidatePath: '/wt/b' },
    ],
  )
  assert.equal(Object.getPrototypeOf(missingCursor[0]), null)

  writeFileSync(
    cursorPath,
    JSON.stringify({ targetRef: 'refs/heads/gone', candidatePath: '/wt/gone' }),
  )
  const unknownCursor = await readWorktreeSweepQueue({
    cursorPath,
    paths: ['/wt/a', '/wt/b'],
    targets: ['refs/heads/main'],
  })
  assert.deepEqual(
    unknownCursor.map(task => ({ ...task })),
    [
      { targetRef: 'refs/heads/main', candidatePath: '/wt/a' },
      { targetRef: 'refs/heads/main', candidatePath: '/wt/b' },
    ],
  )
})

test('writeWorktreeSweepCursor persists cursor and readWorktreeSweepQueue rotates after it', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-cursor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cursorPath = path.join(dir, 'cursor.json')

  await writeWorktreeSweepCursor(cursorPath, {
    targetRef: 'refs/heads/main',
    candidatePath: '/wt/b',
  })
  assert.equal(
    readFileSync(cursorPath, 'utf8'),
    JSON.stringify({ targetRef: 'refs/heads/main', candidatePath: '/wt/b' }),
  )

  const rotated = await readWorktreeSweepQueue({
    cursorPath,
    paths: ['/wt/a', '/wt/b', '/wt/c'],
    targets: ['refs/heads/main'],
  })
  assert.deepEqual(
    rotated.map(task => ({ ...task })),
    [
      { targetRef: 'refs/heads/main', candidatePath: '/wt/c' },
      { targetRef: 'refs/heads/main', candidatePath: '/wt/a' },
      { targetRef: 'refs/heads/main', candidatePath: '/wt/b' },
    ],
  )
})
