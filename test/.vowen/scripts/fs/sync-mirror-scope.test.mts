import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SYNC_MIRROR_GLOBS,
  isSyncedMirrorPath,
  syncMirrorOxfmtExcludeArgs,
  syncMirrorOxlintIgnoreArgs,
} from '../../../../.vowen/scripts/fs/sync-mirror-scope.mts'

test('SYNC_MIRROR_GLOBS defines root-anchored mirror globs', () => {
  assert.ok(SYNC_MIRROR_GLOBS.length > 0)
  assert.ok(SYNC_MIRROR_GLOBS.includes('.vowen/scripts/**'))
  assert.ok(SYNC_MIRROR_GLOBS.includes('.mcp.json'))
  for (const glob of SYNC_MIRROR_GLOBS) {
    assert.equal(glob.startsWith('**/'), false)
  }
})

test('isSyncedMirrorPath matches live mirrors and exempts template sources', () => {
  // Directory globs match both the directory root and descendants.
  assert.equal(isSyncedMirrorPath('.vowen/scripts'), true)
  assert.equal(isSyncedMirrorPath('.vowen/scripts/fs/safe.mts'), true)
  assert.equal(isSyncedMirrorPath('.config'), true)
  assert.equal(isSyncedMirrorPath('.config/oxlintrc.json'), true)
  assert.equal(isSyncedMirrorPath('.claude/hooks/vowen/index.cjs'), true)
  assert.equal(
    isSyncedMirrorPath('.github/actions/vowen/setup/action.yml'),
    true,
  )
  assert.equal(isSyncedMirrorPath('.git-hooks/pre-commit'), true)
  assert.equal(isSyncedMirrorPath('docs/vowen/agents.md/overview.md'), true)
  assert.equal(isSyncedMirrorPath('test/vowen/_shared/helper.mts'), true)

  // Exact file globs match only the exact normalized path.
  assert.equal(isSyncedMirrorPath('.mcp.json'), true)
  assert.equal(isSyncedMirrorPath('.config/repo/vitest.config.mts'), true)
  assert.equal(isSyncedMirrorPath('.config/repo/vitest.settings.mts'), true)

  // Normalization handles Windows separators and leading dot-slash.
  assert.equal(isSyncedMirrorPath('.vowen\\scripts\\fs\\safe.mts'), true)
  assert.equal(isSyncedMirrorPath('./.mcp.json'), true)

  // Template sources and unrelated paths are never treated as live mirrors.
  assert.equal(
    isSyncedMirrorPath('template/base/universal/.vowen/scripts/fs/safe.mts'),
    false,
  )
  assert.equal(isSyncedMirrorPath('template/base/universal/.mcp.json'), false)
  assert.equal(isSyncedMirrorPath('.vowen/scripts-extra/safe.mts'), false)
  assert.equal(isSyncedMirrorPath('.mcp.json.bak'), false)
  assert.equal(isSyncedMirrorPath('src/index.mts'), false)
  assert.equal(isSyncedMirrorPath(''), false)
})

test('syncMirrorOxlintIgnoreArgs and syncMirrorOxfmtExcludeArgs format every glob', () => {
  const oxlintArgs = syncMirrorOxlintIgnoreArgs()
  assert.equal(oxlintArgs.length, SYNC_MIRROR_GLOBS.length * 2)
  for (let i = 0; i < SYNC_MIRROR_GLOBS.length; i += 1) {
    assert.equal(oxlintArgs[i * 2], '--ignore-pattern')
    assert.equal(oxlintArgs[i * 2 + 1], SYNC_MIRROR_GLOBS[i])
  }

  const oxfmtArgs = syncMirrorOxfmtExcludeArgs()
  assert.deepEqual(
    oxfmtArgs,
    SYNC_MIRROR_GLOBS.map(glob => `!${glob}`),
  )
})
