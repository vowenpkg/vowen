import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGitattributes,
  checkGitattributesText,
  runCheckGitattributesCli,
} from '../../../../packages/check/code-is-law/check-gitattributes.mts'

test('checkGitattributesText enforces eol=lf and blocks CRLF code rules and conflict markers', () => {
  const clean = ['# normalize', '* text=auto eol=lf', '*.bat text eol=crlf'].join(
    '\n',
  )
  assert.deepEqual(checkGitattributesText(clean), [])

  const bad = ['<<<<<<< HEAD', '*.ts text eol=crlf'].join('\n')
  assert.deepEqual(
    checkGitattributesText(bad).map(v => v.rule),
    [
      'gitattributes-conflict-marker',
      'gitattributes-crlf-code-rule',
      'gitattributes-missing-lf-rule',
    ],
  )
})

test('checkGitattributes runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitattr-'))
  try {
    assert.equal(checkGitattributes(root).present, false)
    assert.equal(runCheckGitattributesCli([], root), 0)

    writeFileSync(path.join(root, '.gitattributes'), '* text=auto eol=lf\n')
    assert.equal(runCheckGitattributesCli([], root), 0)
    assert.equal(runCheckGitattributesCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.gitattributes'), '*.js text eol=crlf\n')
    assert.equal(runCheckGitattributesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-gitattributes.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGitattributes().ok, true)
})
