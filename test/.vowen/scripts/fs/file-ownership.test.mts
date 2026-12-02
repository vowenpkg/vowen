import assert from 'node:assert/strict'
import test from 'node:test'

import {
  OWNERSHIP_TIERS,
  VOWEN_FILES_MANIFEST_REL,
  isLooseInSegmentedDir,
  looseTrackedPaths,
  ownerOfPath,
  readFileOwnershipMap,
  segmentedDirs,
  type FileOwnershipMap,
} from '../../../../.vowen/scripts/fs/file-ownership.mts'

test('constants expose expected manifest path and ownership tiers', () => {
  assert.equal(
    VOWEN_FILES_MANIFEST_REL,
    'scripts/repo/commit-sync/manifest/vowen-files.json',
  )
  assert.deepEqual(OWNERSHIP_TIERS, ['vowen', 'repo'])
})

test('readFileOwnershipMap reads files map and handles missing or invalid manifests', () => {
  const calls: Array<{ path: string; enc: string }> = []
  const map = readFileOwnershipMap('/repo', (p, enc) => {
    calls.push({ enc, path: p })
    return JSON.stringify({
      files: {
        '.git-hooks/vowen': { owner: 'vowen', tracked: true },
      },
    })
  })
  assert.equal(calls.length, 1)
  assert.ok(calls[0]!.path.endsWith(VOWEN_FILES_MANIFEST_REL))
  assert.equal(calls[0]!.enc, 'utf8')
  assert.deepEqual(map, {
    '.git-hooks/vowen': { owner: 'vowen', tracked: true },
  })

  const withoutFiles = readFileOwnershipMap('/repo', () => JSON.stringify({}))
  assert.equal(withoutFiles, undefined)

  const onReadThrow = readFileOwnershipMap('/repo', () => {
    throw new Error('ENOENT')
  })
  assert.equal(onReadThrow, undefined)

  const onBadJson = readFileOwnershipMap('/repo', () => '{not-json')
  assert.equal(onBadJson, undefined)
})

test('ownerOfPath resolves exact, ancestor, normalized, and missing paths', () => {
  const map: FileOwnershipMap = {
    '.git-hooks/vowen': { owner: 'vowen', tracked: true },
    'README.md': { owner: 'repo', tracked: true },
    scripts: { owner: 'vowen', tracked: true },
  }

  assert.deepEqual(ownerOfPath(map, 'README.md'), {
    owner: 'repo',
    tracked: true,
  })
  assert.deepEqual(ownerOfPath(map, './.git-hooks/vowen/pre-commit'), {
    owner: 'vowen',
    tracked: true,
  })
  assert.deepEqual(ownerOfPath(map, '.git-hooks\\vowen\\nested\\hook.sh'), {
    owner: 'vowen',
    tracked: true,
  })
  assert.equal(ownerOfPath(map, 'scripts-extra/tool.mts'), undefined)
  assert.equal(ownerOfPath(map, 'unowned.txt'), undefined)
})

test('segmentedDirs finds unique sorted parent directories containing tiers', () => {
  const map: FileOwnershipMap = {
    '.git-hooks/vowen/pre-commit': { owner: 'vowen', tracked: true },
    '.git-hooks/repo/custom': { owner: 'repo', tracked: true },
    '.github/actions/vowen/install': { owner: 'vowen', tracked: true },
    'vowen/root-tier.txt': { owner: 'vowen', tracked: true },
    'plain/file.txt': { owner: 'repo', tracked: true },
  }

  assert.deepEqual(segmentedDirs(map), ['.', '.git-hooks', '.github/actions'])
  assert.deepEqual(segmentedDirs({}), [])
})

test('isLooseInSegmentedDir detects loose files in root or nested segmented dirs', () => {
  const segmented = ['.', '.git-hooks', '/server']

  assert.equal(isLooseInSegmentedDir('loose.txt', segmented), true)
  assert.equal(isLooseInSegmentedDir('vowen', segmented), false)
  assert.equal(isLooseInSegmentedDir('repo', segmented), false)

  assert.equal(isLooseInSegmentedDir('.git-hooks/loose.sh', segmented), true)
  assert.equal(isLooseInSegmentedDir('.git-hooks/vowen', segmented), false)
  assert.equal(isLooseInSegmentedDir('.git-hooks/repo', segmented), false)
  assert.equal(
    isLooseInSegmentedDir('.git-hooks/vowen/pre-commit', segmented),
    false,
  )
  assert.equal(isLooseInSegmentedDir('other/file.txt', segmented), false)
  assert.equal(isLooseInSegmentedDir('//server/share', segmented), false)
})

test('looseTrackedPaths returns sorted tracked paths sitting loose in segmented dirs', () => {
  const map: FileOwnershipMap = {
    '.git-hooks/vowen/pre-commit': { owner: 'vowen', tracked: true },
    '.git-hooks/zeta.sh': { owner: 'repo', tracked: true },
    '.git-hooks/alpha.sh': { owner: 'repo', tracked: true },
    '.git-hooks/untracked.sh': { owner: 'repo', tracked: false },
    '.git-hooks/no-flag.sh': { owner: 'repo' },
    'other/file.txt': { owner: 'repo', tracked: true },
  }

  assert.deepEqual(looseTrackedPaths(map), [
    '.git-hooks/alpha.sh',
    '.git-hooks/zeta.sh',
  ])
})
