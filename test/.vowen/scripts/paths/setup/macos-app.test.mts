import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { macOsAppPaths } from '../../../../../.vowen/scripts/paths/setup/macos-app.mts'

test('macOsAppPaths returns Contents, MacOS, Resources, and Info.plist paths', () => {
  const appDir = path.join(path.sep, 'Applications', 'Example.app')
  const contentsDir = path.join(appDir, 'Contents')
  assert.deepEqual(macOsAppPaths(appDir), {
    contents: contentsDir,
    macOS: path.join(contentsDir, 'MacOS'),
    resources: path.join(contentsDir, 'Resources'),
    info: path.join(contentsDir, 'Info.plist'),
  })
})
