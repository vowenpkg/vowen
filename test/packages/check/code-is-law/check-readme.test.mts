import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkReadme,
  checkReadmeText,
  runCheckReadmeCli,
} from '../../../../packages/check/code-is-law/check-readme.mts'

test('checkReadmeText flags missing H1, bare here links, and broken local links', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-readme-'))
  try {
    assert.equal(checkReadme(root).present, false)
    assert.equal(runCheckReadmeCli([], root), 0)

    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, 'docs/guide.md'), '# Guide\n')
    writeFileSync(
      path.join(root, 'README.md'),
      '# Demo\n\nRead [the guide](docs/guide.md) and [site](https://example.com).\n',
    )
    assert.equal(checkReadme(root).ok, true)
    assert.equal(runCheckReadmeCli([], root), 0)
    assert.equal(runCheckReadmeCli(['--json'], root), 0)

    const bad = checkReadmeText(
      root,
      'No heading.\nClick [here](docs/missing.md) for details.\n',
    )
    assert.deepEqual(
      bad.map(v => v.rule),
      [
        'readme-missing-h1',
        'readme-bare-here-link',
        'readme-broken-local-link',
      ],
    )
    writeFileSync(path.join(root, 'README.md'), 'No heading\n')
    assert.equal(runCheckReadmeCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-readme.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkReadme()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
})
