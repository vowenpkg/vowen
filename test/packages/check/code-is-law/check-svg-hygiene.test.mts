import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSvgContent,
  checkSvgHygiene,
  runCheckSvgHygieneCli,
} from '../../../../packages/check/code-is-law/check-svg-hygiene.mts'

test('checkSvgContent catches script tags, javascript URIs, and inline event handlers', () => {
  const clean =
    '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="8"/></svg>'
  assert.deepEqual(checkSvgContent('docs/icon.svg', clean), [])

  const bad =
    '<svg onload="alert(1)"><a href="javascript:alert(2)"><script>x()</script></a></svg>'
  assert.deepEqual(
    checkSvgContent('docs/xss.svg', bad).map(v => v.rule),
    ['svg-script-tag', 'svg-javascript-uri', 'svg-inline-event-handler'],
  )
})

test('checkSvgHygiene handles fixtures, size cap, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-svg-'))
  try {
    assert.equal(runCheckSvgHygieneCli([], root), 0)

    mkdirSync(path.join(root, 'docs'), { recursive: true })
    writeFileSync(path.join(root, 'docs/ok.svg'), '<svg><rect/></svg>')
    assert.equal(checkSvgHygiene(root, ['docs'], 4).scannedFiles, 0)
    assert.equal(runCheckSvgHygieneCli([], root), 0)
    assert.equal(runCheckSvgHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'docs/bad.svg'), '<svg onclick="x()"/>')
    assert.equal(runCheckSvgHygieneCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-svg-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkSvgHygiene().ok, true)
})
