import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMarkdownHygiene,
  checkMarkdownHygieneText,
  runCheckMarkdownHygieneCli,
} from '../../../../packages/check/code-is-law/check-markdown-hygiene.mts'

test('checkMarkdownHygieneText catches unclosed code fences and bare [here] links', () => {
  const clean = [
    '# Guide',
    '```md',
    '[here](ignored-inside-fence)',
    '```',
    'Read [the docs](docs/guide.md).',
  ].join('\n')
  assert.deepEqual(checkMarkdownHygieneText('docs/ok.md', clean), [])

  const bad = [
    'Click [here](docs/x.md) for info.',
    'Do not [run](javascript:alert(1)) or [open](data:text/html,<script>).',
    '> [!INFO] unsupported alert keyword',
    '- [X] uppercase checkbox',
    '```sh',
    'echo unclosed',
  ].join('\n')
  assert.deepEqual(
    checkMarkdownHygieneText('docs/bad.md', bad).map(v => v.rule),
    [
      'bare-here-link',
      'markdown-javascript-link',
      'markdown-data-html-uri',
      'invalid-gfm-alert',
      'malformed-task-list',
      'unclosed-code-fence',
    ],
  )
})

test('checkMarkdownHygiene scans docs/ and agents/ cleanly on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-md-hygiene-'))
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, 'docs/ok.md'), '# OK\n')
    assert.equal(checkMarkdownHygiene(root).ok, true)
    assert.equal(runCheckMarkdownHygieneCli([], root), 0)
    assert.equal(runCheckMarkdownHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'docs/bad.md'), 'See [click here](a.md)\n')
    assert.equal(runCheckMarkdownHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-markdown-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkMarkdownHygiene()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.ok(live.scannedFiles > 0)
})
