import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkLicense,
  runCheckLicenseCli,
} from '../../../../packages/check/code-is-law/check-license.mts'

test('checkLicense validates LICENSE / LICENSE.md presence, content, and placeholders', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-license-'))
  try {
    assert.equal(checkLicense(root).checked, false)
    assert.equal(runCheckLicenseCli([], root), 0)

    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ license: 'UNLICENSED' }))
    assert.equal(checkLicense(root).checked, false)

    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ license: 'MIT' }))
    assert.equal(checkLicense(root).violations[0]?.rule, 'missing-license-file')
    assert.equal(runCheckLicenseCli([], root), 1)

    writeFileSync(path.join(root, 'LICENSE.md'), '   \n')
    assert.equal(checkLicense(root).violations[0]?.rule, 'empty-license-file')

    writeFileSync(path.join(root, 'LICENSE.md'), 'Copyright <year> [fullname]\n')
    assert.equal(checkLicense(root).violations[0]?.rule, 'placeholder-license-text')

    writeFileSync(path.join(root, 'LICENSE'), 'MIT License\nCopyright 2026 Vowen\n')
    assert.equal(checkLicense(root).ok, true)
    assert.equal(runCheckLicenseCli([], root), 0)
    assert.equal(runCheckLicenseCli(['--json'], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-license.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkLicense().ok, true)
})
