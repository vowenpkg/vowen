import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGitAuthors,
  checkGitAuthorsText,
  runCheckGitAuthorsCli,
} from '../../../../packages/check/code-is-law/check-git-authors.mts'

test('checkGitAuthorsText validates JSON, non-empty arrays, deduplication, and sentinels', () => {
  assert.deepEqual(
    checkGitAuthorsText('{bad').map(v => v.rule),
    ['git-authors-invalid-json'],
  )
  assert.deepEqual(
    checkGitAuthorsText('{}').map(v => v.rule),
    ['git-authors-invalid-json'],
  )

  assert.deepEqual(
    checkGitAuthorsText(
      JSON.stringify({
        denylist: {
          emails: ['*@example.com'],
          names: ['claude code'],
        },
      }),
    ),
    [],
  )

  assert.deepEqual(
    checkGitAuthorsText(
      JSON.stringify({
        denylist: {
          emails: ['a@b.com', 'A@B.COM', ''],
          names: ['other'],
        },
      }),
    ).map(v => v.rule),
    [
      'git-authors-duplicate-entry',
      'git-authors-invalid-entry',
      'git-authors-missing-sentinel',
      'git-authors-missing-sentinel',
    ],
  )

  assert.deepEqual(
    checkGitAuthorsText(
      JSON.stringify({ denylist: { emails: [], names: [] } }),
    ).map(v => v.rule),
    ['git-authors-empty-denylist', 'git-authors-empty-denylist'],
  )
})

test('checkGitAuthors runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitauthors-'))
  try {
    assert.equal(checkGitAuthors(root).present, false)
    assert.equal(runCheckGitAuthorsCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/git-authors.json'),
      JSON.stringify({
        denylist: { emails: ['*@example.com'], names: ['claude code'] },
      }),
    )
    assert.equal(runCheckGitAuthorsCli([], root), 0)
    assert.equal(runCheckGitAuthorsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/git-authors.json'),
      JSON.stringify({ denylist: { emails: [], names: [] } }),
    )
    assert.equal(runCheckGitAuthorsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-git-authors.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGitAuthors().ok, true)
})
