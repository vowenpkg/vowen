import assert from 'node:assert/strict'
import test from 'node:test'
import { GIT_CONTEXT_VARS } from '../../../../../../template/base/universal/.git-hooks/_shared/git-context-vars.mts'

test('GIT_CONTEXT_VARS lists all repository-discovery override env vars', () => {
  const expected = [
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CEILING_DIRECTORIES',
    'GIT_COMMON_DIR',
    'GIT_DIR',
    'GIT_INDEX_FILE',
    'GIT_NAMESPACE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_PREFIX',
    'GIT_WORK_TREE',
  ]
  assert.deepEqual([...GIT_CONTEXT_VARS], expected)
  assert.equal(new Set(GIT_CONTEXT_VARS).size, expected.length)
})
