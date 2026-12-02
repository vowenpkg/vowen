import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { repositorySourceRoot } from '../../../../../../template/base/universal/.git-hooks/_shared/repo-source-root.mts'

function createRepoWithManifest(
  dir: string,
  bundle: unknown,
  inventory: unknown,
): string {
  const manifestDir = path.join(dir, 'scripts/repo/commit-sync/manifest')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(path.join(manifestDir, 'bundle.json'), JSON.stringify(bundle))
  writeFileSync(
    path.join(manifestDir, 'vowen-files.json'),
    JSON.stringify(inventory),
  )
  return dir
}

test('repositorySourceRoot returns root for non-template files and invalid manifests', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-src-root-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(repositorySourceRoot(dir, path.join(dir, 'src/index.ts')), dir)

  assert.equal(
    repositorySourceRoot(
      dir,
      path.join(dir, 'template/base/universal/src/index.ts'),
    ),
    dir,
  )

  const escapedRepo = path.join(dir, 'escaped')
  const outside = path.join(dir, 'outside-bundle.json')
  writeFileSync(outside, '{}')
  mkdirSync(path.join(escapedRepo, 'scripts/repo/commit-sync/manifest'), {
    recursive: true,
  })
  symlinkSync(
    outside,
    path.join(escapedRepo, 'scripts/repo/commit-sync/manifest/bundle.json'),
  )
  writeFileSync(
    path.join(
      escapedRepo,
      'scripts/repo/commit-sync/manifest/vowen-files.json',
    ),
    '{}',
  )
  assert.equal(
    repositorySourceRoot(
      escapedRepo,
      path.join(escapedRepo, 'template/base/universal/a.ts'),
    ),
    escapedRepo,
  )

  const nullBundleRepo = createRepoWithManifest(
    path.join(dir, 'null-bundle'),
    null,
    { files: {} },
  )
  assert.equal(
    repositorySourceRoot(
      nullBundleRepo,
      path.join(nullBundleRepo, 'template/base/universal/a.ts'),
    ),
    nullBundleRepo,
  )

  const badShapesRepo = createRepoWithManifest(
    path.join(dir, 'bad-shapes'),
    { mirror: 'not-an-array' },
    { files: 'not-an-object' },
  )
  assert.equal(
    repositorySourceRoot(
      badShapesRepo,
      path.join(badShapesRepo, 'template/base/universal/a.ts'),
    ),
    badShapesRepo,
  )

  const origExec = RegExp.prototype.exec
  t.mock.method(
    RegExp.prototype,
    'exec',
    function (this: RegExp, input: string) {
      if (this.source.includes('?<layer>')) {
        return {
          groups: { layer: '', destination: '' },
        } as unknown as RegExpExecArray
      }
      return origExec.call(this, input)
    },
  )
  assert.equal(
    repositorySourceRoot(
      badShapesRepo,
      path.join(badShapesRepo, 'template/base/universal/a.ts'),
    ),
    badShapesRepo,
  )
})

test('repositorySourceRoot resolves owned layer paths across files, mirror entries, and cache eviction', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-src-owned-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repo = createRepoWithManifest(
    path.join(dir, 'repo-main'),
    {
      mirror: [
        null,
        'ignored',
        { path: 'exact.txt', type: 'file' },
        { path: '.git-hooks', type: 'dir' },
      ],
    },
    {
      files: {
        'package.json': {},
      },
    },
  )

  assert.equal(
    repositorySourceRoot(
      repo,
      path.join(repo, 'template/base/universal/package.json'),
    ),
    path.join(repo, 'template/base/universal'),
  )
  assert.equal(
    repositorySourceRoot(
      repo,
      path.join(repo, 'template/preset/conditional/cli/exact.txt'),
    ),
    path.join(repo, 'template/preset/conditional/cli'),
  )
  assert.equal(
    repositorySourceRoot(
      repo,
      path.join(repo, 'template/overrides/custom/.git-hooks/pre-push'),
    ),
    path.join(repo, 'template/overrides/custom'),
  )
  assert.equal(
    repositorySourceRoot(
      repo,
      path.join(repo, 'template/base/universal/unowned.txt'),
    ),
    repo,
  )

  for (let i = 0; i < 5; i += 1) {
    const extraRepo = createRepoWithManifest(
      path.join(dir, `repo-${i}`),
      { mirror: [] },
      { files: { 'owned.txt': {} } },
    )
    assert.equal(
      repositorySourceRoot(
        extraRepo,
        path.join(extraRepo, 'template/preset/universal/owned.txt'),
      ),
      path.join(extraRepo, 'template/preset/universal'),
    )
  }
})
