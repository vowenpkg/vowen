import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPublicSurface,
  runCheckPublicSurfaceCli,
  scanPublicSurfaceText,
} from '../../../../packages/check/code-is-law/check-public-surface.mts'

test('scanPublicSurfaceText flags personal paths, private URLs, and AI attribution while allowing placeholders', () => {
  const clean = [
    'Use `/Users/example/project` or `<repo-root>`.',
    'See https://github.com/vowenpkg/vowen.',
  ].join('\n')
  assert.deepEqual(scanPublicSurfaceText('docs/ok.md', clean), [])

  const bad = [
    'Local clone: /Users/jdoe/work/vowen',
    'Thread: https://myco.slack.com/archives/C123456',
    'Issue: https://linear.app/acme/issue/ENG-42',
    'Co-Authored-By: Claude <noreply@anthropic.com>',
  ].join('\n')
  assert.deepEqual(
    scanPublicSurfaceText('docs/bad.md', bad).map(v => v.rule),
    [
      'personal-path-leak',
      'private-work-url',
      'private-work-url',
      'ai-attribution-trailer',
    ],
  )
})

test('checkPublicSurface scans README.md, docs/, agents/ and passes on live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-public-surface-'))
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, 'README.md'), '# Demo\n')
    writeFileSync(path.join(root, 'docs/guide.md'), 'Run from `<repo-root>`.\n')
    assert.equal(checkPublicSurface(root).ok, true)
    assert.equal(runCheckPublicSurfaceCli([], root), 0)
    assert.equal(runCheckPublicSurfaceCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'docs/leak.md'),
      'Home: /home/realperson/secret\n',
    )
    assert.equal(checkPublicSurface(root).ok, false)
    assert.equal(runCheckPublicSurfaceCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-public-surface.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)

  const live = checkPublicSurface()
  assert.equal(live.ok, true)
  assert.ok(live.scannedFiles > 0)
})
