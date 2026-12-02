import assert from 'node:assert/strict'
import test from 'node:test'

import {
  shardRelativePath,
  shardTestIdentity,
  shardTestKey,
} from '../../../../../.vowen/scripts/cover/shard/paths.mts'

test('shardRelativePath normalizes paths inside root and relative paths', () => {
  assert.equal(
    shardRelativePath('/repo/root/', '/repo/root/src/index.mts'),
    'src/index.mts',
  )
  assert.equal(
    shardRelativePath('/repo/root', './test/unit/example.test.mts'),
    'test/unit/example.test.mts',
  )
  assert.equal(
    shardRelativePath('C:\\repo\\root\\', 'C:\\repo\\root\\src\\a.mts'),
    'src/a.mts',
  )
})

test('shardRelativePath rejects empty, dot, parent traversal, absolute, drive, and null-byte paths', () => {
  for (const invalid of [
    '',
    '.',
    'src\0file.mts',
    '/other/root/file.mts',
    'D:/outside/file.mts',
    '../a.mts',
    'a/../../b.mts',
  ]) {
    assert.throws(
      () => shardRelativePath('/repo/root', invalid),
      /Invalid coverage shard path:/u,
    )
  }
})

test('shardTestIdentity normalizes file relative to root and shardTestKey builds stable JSON key', () => {
  const identity = shardTestIdentity({
    root: '/repo/root',
    lane: 'fast',
    suite: 'main',
    project: 'unit',
    pool: 'forks',
    file: '/repo/root/test/a.test.mts',
  })

  assert.deepEqual(identity, {
    lane: 'fast',
    suite: 'main',
    project: 'unit',
    pool: 'forks',
    file: 'test/a.test.mts',
  })
  assert.equal(
    shardTestKey(identity),
    '["fast","main","unit","forks","test/a.test.mts"]',
  )
})
