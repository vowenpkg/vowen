import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  FULL_DISK_ACCESS_PANE,
  FULL_DISK_ACCESS_PROBE,
  ITERM2_SPEC_PATH,
} from '../../../../../.vowen/scripts/paths/setup/iterm2.mts'
import { getUserHomeDir } from '../../../../../.vowen/scripts/paths/runtime.mts'

test('iterm2 paths expose spec path, probe path, and preferences pane URL', () => {
  assert.equal(path.isAbsolute(ITERM2_SPEC_PATH), true)
  assert.equal(
    ITERM2_SPEC_PATH.endsWith(
      path.join('.vowen', 'scripts', 'setup', 'iterm2', 'config.json'),
    ),
    true,
  )
  assert.equal(
    FULL_DISK_ACCESS_PROBE,
    path.join(getUserHomeDir(), 'Library', 'Safari'),
  )
  assert.equal(
    FULL_DISK_ACCESS_PANE,
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  )
})

test('FULL_DISK_ACCESS_PROBE respects HOME override in a fresh process', t => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'iterm2-paths-'))
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }))

  const moduleUrl = pathToFileURL(
    path.resolve('.vowen/scripts/paths/setup/iterm2.mts'),
  ).href
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { FULL_DISK_ACCESS_PROBE } from ${JSON.stringify(moduleUrl)}; console.log(FULL_DISK_ACCESS_PROBE);`,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), path.join(fakeHome, 'Library', 'Safari'))
})
