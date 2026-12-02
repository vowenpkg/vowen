import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkHtmlContent,
  checkHtmlHygiene,
  runCheckHtmlHygieneCli,
} from '../../../../packages/check/code-is-law/check-html-hygiene.mts'

test('checkHtmlContent catches plaintext external assets and personal home paths', () => {
  const clean = [
    '<link rel="stylesheet" href="https://cdn.example.com/a.css">',
    '<script src="http://localhost:8080/dev.js"></script>',
    '<p>Example path: /Users/jdoe/project and /home/runner/work</p>',
  ].join('\n')
  assert.deepEqual(checkHtmlContent('docs/index.html', clean), [])

  const bad = [
    '<script src="http://cdn.example.com/app.js"></script>',
    '<p>Built from /Users/realperson/secret-repo</p>',
  ].join('\n')
  assert.deepEqual(
    checkHtmlContent('docs/bad.html', bad).map(v => v.rule),
    ['html-plaintext-external-asset', 'html-personal-path'],
  )
})

test('checkHtmlHygiene handles fixtures, size cap, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-html-'))
  try {
    assert.equal(runCheckHtmlHygieneCli([], root), 0)

    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, 'docs/ok.html'), '<h1>Hello</h1>')
    assert.equal(checkHtmlHygiene(root, ['docs'], 4).scannedFiles, 0)
    assert.equal(runCheckHtmlHygieneCli([], root), 0)
    assert.equal(runCheckHtmlHygieneCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'docs/bad.html'),
      '<link href="http://cdn.example.com/a.css">',
    )
    assert.equal(runCheckHtmlHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-html-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkHtmlHygiene().ok, true)
})
