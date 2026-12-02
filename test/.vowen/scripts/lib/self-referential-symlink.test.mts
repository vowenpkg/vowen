import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyStagedPath,
  classifyTrackedSymlink,
  isNodeModulesPath,
  NODE_MODULES_REASON,
  resolveTargetInRepo,
} from '../../../../.vowen/scripts/lib/self-referential-symlink.mts'

const REPO_ROOT = '/tmp/vowen-repo'

test('isNodeModulesPath detects node_modules segments across POSIX and Windows paths', () => {
  assert.equal(isNodeModulesPath('node_modules'), true)
  assert.equal(isNodeModulesPath('node_modules/pkg/index.js'), true)
  assert.equal(isNodeModulesPath('packages/a/node_modules'), true)
  assert.equal(isNodeModulesPath('packages/a/node_modules/pkg'), true)
  assert.equal(isNodeModulesPath('packages\\a\\node_modules\\pkg'), true)

  assert.equal(isNodeModulesPath('packages/a/my_node_modules/index.js'), false)
  assert.equal(isNodeModulesPath('src/index.mts'), false)
})

test('resolveTargetInRepo resolves in-repo targets and rejects escapes', () => {
  // Absolute targets
  assert.equal(resolveTargetInRepo('/a/b/link', REPO_ROOT, REPO_ROOT), '/')
  assert.equal(
    resolveTargetInRepo('/a/b/link', `${REPO_ROOT}/packages/foo`, REPO_ROOT),
    '/packages/foo',
  )
  assert.equal(
    resolveTargetInRepo('/a/b/link', `${REPO_ROOT}-other/file`, REPO_ROOT),
    undefined,
  )
  assert.equal(
    resolveTargetInRepo('/a/b/link', '/usr/bin/env', REPO_ROOT),
    undefined,
  )

  // Relative targets from root and nested paths
  assert.equal(
    resolveTargetInRepo('/link', './sub/file', REPO_ROOT),
    '/sub/file',
  )
  assert.equal(resolveTargetInRepo('/link', '..', REPO_ROOT), undefined)
  assert.equal(
    resolveTargetInRepo('/a/b/link', '../c//./d', REPO_ROOT),
    '/a/c/d',
  )
  assert.equal(resolveTargetInRepo('/a/b/link', '../..', REPO_ROOT), '/')
  assert.equal(
    resolveTargetInRepo('/a/b/link', '../../..', REPO_ROOT),
    undefined,
  )
})

test('classifyTrackedSymlink flags node_modules, self-references, ancestors, and repo-internal absolutes', () => {
  // node_modules link path
  assert.deepEqual(
    classifyTrackedSymlink('node_modules/foo', '../bar', REPO_ROOT),
    {
      linkPath: 'node_modules/foo',
      reason: NODE_MODULES_REASON,
      target: '../bar',
    },
  )

  // Empty / whitespace-only target is allowed (degenerate broken link, not a loop)
  assert.equal(classifyTrackedSymlink('a/b/link', '', REPO_ROOT), undefined)
  assert.equal(classifyTrackedSymlink('a/b/link', '   ', REPO_ROOT), undefined)

  // Self-referential: resolves to own path
  assert.deepEqual(classifyTrackedSymlink('a/b/link', './link', REPO_ROOT), {
    linkPath: 'a/b/link',
    reason: 'self-referential (target resolves to its own path)',
    target: 'link',
  })
  assert.deepEqual(
    classifyTrackedSymlink('a/b/link', `${REPO_ROOT}/a/b/link`, REPO_ROOT),
    {
      linkPath: 'a/b/link',
      reason: 'self-referential (target resolves to its own path)',
      target: `${REPO_ROOT}/a/b/link`,
    },
  )

  // Ancestor of link (relative and root)
  assert.deepEqual(classifyTrackedSymlink('a/b/link', '..', REPO_ROOT), {
    linkPath: 'a/b/link',
    reason:
      'self-referential (target is an ancestor of the link, so the path loops)',
    target: '..',
  })
  assert.deepEqual(classifyTrackedSymlink('a/b/link', '../..', REPO_ROOT), {
    linkPath: 'a/b/link',
    reason:
      'self-referential (target is an ancestor of the link, so the path loops)',
    target: '../..',
  })

  // Absolute path inside repo (neither self nor ancestor)
  assert.deepEqual(
    classifyTrackedSymlink('a/b/link', `${REPO_ROOT}/other/file`, REPO_ROOT),
    {
      linkPath: 'a/b/link',
      reason: 'absolute path inside the repo (use a relative link)',
      target: `${REPO_ROOT}/other/file`,
    },
  )

  // Safe symlinks: relative sibling, relative escape, external absolute
  assert.equal(
    classifyTrackedSymlink('a/b/link', '../c/file', REPO_ROOT),
    undefined,
  )
  assert.equal(
    classifyTrackedSymlink('a/b/link', '../../../outside', REPO_ROOT),
    undefined,
  )
  assert.equal(
    classifyTrackedSymlink('a/b/link', '/usr/bin/env', REPO_ROOT),
    undefined,
  )
})

test('classifyStagedPath handles files, node_modules, and symlinks', () => {
  assert.deepEqual(
    classifyStagedPath('packages\\x\\node_modules', undefined, REPO_ROOT),
    {
      linkPath: 'packages/x/node_modules',
      reason: NODE_MODULES_REASON,
      target: '',
    },
  )
  assert.deepEqual(
    classifyStagedPath('node_modules/pkg', '..\\other', REPO_ROOT),
    {
      linkPath: 'node_modules/pkg',
      reason: NODE_MODULES_REASON,
      target: '../other',
    },
  )
  assert.equal(
    classifyStagedPath('src/index.mts', undefined, REPO_ROOT),
    undefined,
  )
  assert.deepEqual(classifyStagedPath('a/link', '.', REPO_ROOT), {
    linkPath: 'a/link',
    reason:
      'self-referential (target is an ancestor of the link, so the path loops)',
    target: '.',
  })
  assert.equal(
    classifyStagedPath('a/link', '../b/target', REPO_ROOT),
    undefined,
  )
})
