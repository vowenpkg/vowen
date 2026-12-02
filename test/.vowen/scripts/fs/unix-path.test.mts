import assert from 'node:assert/strict'
import test from 'node:test'

import { toUnixPath } from '../../../../.vowen/scripts/fs/unix-path.mts'

test('toUnixPath converts backslashes to forward slashes across path forms', () => {
  assert.equal(toUnixPath(''), '')
  assert.equal(toUnixPath('a/b/c.mts'), 'a/b/c.mts')
  assert.equal(toUnixPath('/usr/local/bin/node'), '/usr/local/bin/node')
  assert.equal(toUnixPath('a\\b\\c.mts'), 'a/b/c.mts')
  assert.equal(
    toUnixPath('C:\\Users\\alice\\repo\\file.mts'),
    'C:/Users/alice/repo/file.mts',
  )
  assert.equal(toUnixPath('a\\b/c\\d/'), 'a/b/c/d/')
  assert.equal(toUnixPath('\\\\server\\share\\dir'), '//server/share/dir')
})
