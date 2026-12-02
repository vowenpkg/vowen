import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkNodeImports,
  checkNodeImportsText,
  runCheckNodeImportsCli,
} from '../../../../packages/check/code-is-law/check-node-imports.mts'

test('checkNodeImportsText flags unprefixed Node built-in imports', () => {
  assert.deepEqual(
    checkNodeImportsText(
      'src/ok.mts',
      "import fs from 'node:fs'\nimport path from 'node:path'\n",
    ),
    [],
  )
  assert.deepEqual(
    checkNodeImportsText(
      'src/bad.mts',
      "import { readFileSync } from 'fs'\nimport path from \"path\"\n",
    ).map(v => v.specifier),
    ['fs', 'path'],
  )
})

test('checkNodeImports scans temp fixtures and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-nodeimp-'))
  try {
    assert.equal(runCheckNodeImportsCli([], root), 0)

    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(
      path.join(root, 'src/ok.mts'),
      "import os from 'node:os'\nexport const h = os.homedir()\n",
    )
    assert.equal(runCheckNodeImportsCli([], root), 0)
    assert.equal(runCheckNodeImportsCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'src/bad.mts'),
      "import crypto from 'crypto'\n",
    )
    assert.equal(runCheckNodeImportsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-node-imports.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkNodeImports().ok, true)
})
