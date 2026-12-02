import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  activeGitFixtureCount,
  cleanupAllGitFixtures,
  DEFAULT_GIT_FIXTURE_BRANCH,
  DEFAULT_GIT_FIXTURE_CONFIG,
  DEFAULT_GIT_FIXTURE_IDENTITY,
  gitFixtureEnv,
  gitIn,
  makeEmptyGitTemplateDir,
  makeFixtureHandle,
  makeGitRepo,
  makeRepoWithBareOrigin,
  removeSnapshot,
  restoreRepo,
  snapshotRepo,
} from '../../../../../../../../template/base/universal/test/vowen/common/fixture/git.mts'

describe('git fixture helpers', () => {
  after(() => {
    cleanupAllGitFixtures()
  })

  it('builds isolated gitFixtureEnv with default identity and sorted config', () => {
    const env = gitFixtureEnv()
    assert.equal(env['GIT_AUTHOR_EMAIL'], DEFAULT_GIT_FIXTURE_IDENTITY.email)
    assert.equal(env['GIT_AUTHOR_NAME'], DEFAULT_GIT_FIXTURE_IDENTITY.name)
    assert.equal(env['GIT_COMMITTER_EMAIL'], DEFAULT_GIT_FIXTURE_IDENTITY.email)
    assert.equal(env['GIT_COMMITTER_NAME'], DEFAULT_GIT_FIXTURE_IDENTITY.name)
    assert.equal(env['GIT_AUTHOR_DATE'], undefined)
    assert.equal(env['GIT_COMMITTER_DATE'], undefined)

    const keys = Object.keys(DEFAULT_GIT_FIXTURE_CONFIG).toSorted()
    assert.equal(env['GIT_CONFIG_COUNT'], String(keys.length))
    keys.forEach((key, index) => {
      assert.equal(env[`GIT_CONFIG_KEY_${index}`], key)
      assert.equal(
        env[`GIT_CONFIG_VALUE_${index}`],
        DEFAULT_GIT_FIXTURE_CONFIG[key],
      )
    })
  })

  it('includes custom identity, date, and extraConfig overrides in gitFixtureEnv', () => {
    const env = gitFixtureEnv({
      extraConfig: { 'core.autocrlf': 'true', 'custom.flag': 'yes' },
      identity: {
        date: '2026-01-02T03:04:05Z',
        email: 'custom@vowen.invalid',
        name: 'Custom Author',
      },
    })
    assert.equal(env['GIT_AUTHOR_NAME'], 'Custom Author')
    assert.equal(env['GIT_AUTHOR_EMAIL'], 'custom@vowen.invalid')
    assert.equal(env['GIT_AUTHOR_DATE'], '2026-01-02T03:04:05Z')
    assert.equal(env['GIT_COMMITTER_DATE'], '2026-01-02T03:04:05Z')
    const count = Number(env['GIT_CONFIG_COUNT'])
    const pairs = new Map<string, string>()
    for (let i = 0; i < count; i += 1) {
      pairs.set(env[`GIT_CONFIG_KEY_${i}`]!, env[`GIT_CONFIG_VALUE_${i}`]!)
    }
    assert.equal(pairs.get('core.autocrlf'), 'true')
    assert.equal(pairs.get('custom.flag'), 'yes')
  })

  it('creates an empty git template dir', t => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpl-test-'))
    t.after(() => rmSync(parent, { force: true, recursive: true }))
    const tpl = makeEmptyGitTemplateDir(parent)
    assert.equal(tpl, path.join(parent, 'empty-git-template'))
    assert.equal(existsSync(tpl), true)
  })

  it('creates a repo with defaults, commits files, runs gitIn, and cleans up idempotently', t => {
    const beforeCount = activeGitFixtureCount()
    const fixture = makeGitRepo()
    t.after(() => fixture.cleanup())

    assert.equal(activeGitFixtureCount(), beforeCount + 1)
    assert.equal(
      fixture.git('symbolic-ref', '--short', 'HEAD'),
      DEFAULT_GIT_FIXTURE_BRANCH,
    )
    assert.equal(
      gitIn(fixture.dir, 'rev-parse', '--is-inside-work-tree'),
      'true',
    )

    const sha1 = fixture.commit({ message: 'first commit!' })
    assert.match(sha1, /^[0-9a-f]{40}$/)
    assert.equal(
      readFileSync(path.join(fixture.dir, 'first-commit-.txt'), 'utf8'),
      'first commit!\n',
    )

    const written = fixture.writeFile('nested/file.txt', 'hello world\n')
    assert.equal(written, path.join(fixture.dir, 'nested/file.txt'))
    const sha2 = fixture.commit({
      contents: 'override\n',
      file: 'nested/file.txt',
      message: 'second commit',
    })
    assert.match(sha2, /^[0-9a-f]{40}$/)
    assert.equal(fixture.git('rev-list', '--count', 'HEAD'), '2')

    fixture.cleanup()
    assert.equal(existsSync(fixture.root), false)
    assert.equal(activeGitFixtureCount(), beforeCount)
    fixture.cleanup()
    assert.equal(activeGitFixtureCount(), beforeCount)
  })

  it('creates a repo with initialCommit, custom branch, identity, extraConfig, and prefix', t => {
    const fixture = makeGitRepo({
      branch: 'trunk',
      extraConfig: { 'user.useConfigOnly': 'false' },
      identity: {
        date: '2026-02-03T04:05:06Z',
        email: 'trunk@vowen.invalid',
        name: 'Trunk User',
      },
      initialCommit: true,
      prefix: 'custom-prefix-',
    })
    t.after(() => fixture.cleanup())

    assert.ok(path.basename(fixture.root).startsWith('custom-prefix-'))
    assert.equal(fixture.git('symbolic-ref', '--short', 'HEAD'), 'trunk')
    assert.equal(fixture.git('log', '-1', '--pretty=%s'), 'initial commit')
    assert.equal(fixture.git('log', '-1', '--pretty=%an'), 'Trunk User')
  })

  it('creates a repo with bare origin both unpushed and pushed', t => {
    const unpushed = makeRepoWithBareOrigin()
    t.after(() => unpushed.cleanup())
    assert.equal(
      unpushed.gitIn(unpushed.originDir, 'rev-parse', '--is-bare-repository'),
      'true',
    )
    assert.equal(unpushed.git('ls-remote', 'origin'), '')

    const pushed = makeRepoWithBareOrigin({
      branch: 'develop',
      prefix: 'origin-pushed-',
      push: true,
    })
    t.after(() => pushed.cleanup())
    assert.ok(path.basename(pushed.root).startsWith('origin-pushed-'))
    const remoteHeads = pushed.git('ls-remote', '--heads', 'origin')
    assert.ok(remoteHeads.includes('refs/heads/develop'))
  })

  it('snapshots, restores, and removes snapshots', t => {
    const fixture = makeGitRepo({ initialCommit: true })
    t.after(() => fixture.cleanup())

    const firstSha = fixture.commit({
      contents: 'v1\n',
      file: 'data.txt',
      message: 'v1',
    })
    const autoSnap = fixture.snapshot()
    assert.equal(existsSync(autoSnap.snapshotDir), true)

    const customInto = path.join(fixture.root, 'explicit-snap')
    const explicitSnap = snapshotRepo({ dir: fixture.dir, into: customInto })
    assert.equal(explicitSnap.snapshotDir, customInto)

    fixture.commit({ contents: 'v2\n', file: 'data.txt', message: 'v2' })
    assert.notEqual(fixture.git('rev-parse', 'HEAD'), firstSha)

    restoreRepo(autoSnap)
    assert.equal(fixture.git('rev-parse', 'HEAD'), firstSha)
    assert.equal(
      readFileSync(path.join(fixture.dir, 'data.txt'), 'utf8'),
      'v1\n',
    )

    removeSnapshot(explicitSnap)
    assert.equal(existsSync(explicitSnap.snapshotDir), false)
  })

  it('tracks and cleans up all active fixtures via cleanupAllGitFixtures', () => {
    const baseline = activeGitFixtureCount()
    const a = makeGitRepo()
    const b = makeGitRepo()
    assert.equal(activeGitFixtureCount(), baseline + 2)

    cleanupAllGitFixtures()
    assert.equal(activeGitFixtureCount(), 0)
    assert.equal(existsSync(a.root), false)
    assert.equal(existsSync(b.root), false)
  })

  it('constructs a handle directly via makeFixtureHandle', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-handle-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const dir = path.join(root, 'repo')
    const env = gitFixtureEnv()
    const handle = makeFixtureHandle({ dir, env, root })
    assert.equal(handle.dir, dir)
    assert.equal(handle.root, root)
    assert.equal(handle.env, env)
    assert.equal(typeof handle.runner, 'function')
  })
})
