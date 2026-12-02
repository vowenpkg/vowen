import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import {
  resolvePnpmUserConfigPath,
  resolveWindowsLocalAppDataPath,
} from '../../../../.vowen/scripts/paths/npm.mts'

test('resolveWindowsLocalAppDataPath joins AppData/Local', () => {
  assert.equal(
    resolveWindowsLocalAppDataPath('/users/alice'),
    path.join('/users/alice', 'AppData', 'Local'),
  )
})

test('resolvePnpmUserConfigPath handles configHome and platform branches', () => {
  assert.equal(
    resolvePnpmUserConfigPath('linux', '/users/alice', {
      configHome: '/custom/xdg',
    }),
    path.join('/custom/xdg', 'pnpm', 'config.yaml'),
  )
  assert.equal(
    resolvePnpmUserConfigPath('darwin', '/users/alice'),
    path.join('/users/alice', 'Library', 'Preferences', 'pnpm', 'config.yaml'),
  )
  assert.equal(
    resolvePnpmUserConfigPath('win32', '/users/alice'),
    path.join('/users/alice', 'AppData', 'Local', 'pnpm', 'config.yaml'),
  )
  assert.equal(
    resolvePnpmUserConfigPath('linux', '/users/alice'),
    path.join('/users/alice', '.config', 'pnpm', 'config.yaml'),
  )
})
