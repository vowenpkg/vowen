import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const snippet = path.join(
  root,
  'template/base/conditional/rust/blaze/workspace-metadata.toml',
)

test('the optional Blaze workspace pin parses as the dated release value', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-blaze-pin-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(
    path.join(directory, 'Cargo.toml'),
    `[workspace]\n${readFileSync(snippet, 'utf8')}`,
  )

  const result = spawnSync(
    'cargo',
    [
      'metadata',
      '--format-version=1',
      '--no-deps',
      '--offline',
      '--manifest-path',
      path.join(directory, 'Cargo.toml'),
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 0, result.stderr)
  const metadata = JSON.parse(result.stdout)
  assert.equal(metadata.metadata.blaze.version, '0.20261027.0')
})
