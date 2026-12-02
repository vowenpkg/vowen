import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  detectPlatform,
  jq,
  resolveLibHelper,
} from '../../../../../.vowen/scripts/setup/lib/bootstrap-common.mts'

test('resolveLibHelper prefers .mts when present and falls back to .mjs', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lib-helper-'))
  try {
    assert.equal(
      resolveLibHelper('platform', dir),
      path.join(dir, 'platform.mjs'),
    )
    writeFileSync(path.join(dir, 'platform.mts'), '')
    assert.equal(
      resolveLibHelper('platform', dir),
      path.join(dir, 'platform.mts'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detectPlatform and jq execute live .mts bootstrap helpers cleanly', () => {
  const platform = detectPlatform()
  assert.match(platform, /^(?:darwin|linux|win32)-(?:arm64|x64)(?:-musl)?$/)
  const pnpmVersion = jq('pnpm', 'version')
  assert.match(pnpmVersion ?? '', /^\d+\.\d+\.\d+/)
})
