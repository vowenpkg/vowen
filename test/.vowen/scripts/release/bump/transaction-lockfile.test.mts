import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  findTrackedLockfiles,
  planCargoLockChanges,
  refreshLockfilesWithByteDiff,
} from '../../../../../.vowen/scripts/release/bump/lockfile.mts'
import { writeAndCommitBump } from '../../../../../.vowen/scripts/release/bump/manifest-write.mts'
import {
  BumpInterruptError,
  executeBumpTransaction,
} from '../../../../../.vowen/scripts/release/bump/transaction.mts'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim()
}

function initGitRepo(dir: string): void {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Vowen Tester'])
  git(dir, ['config', 'user.email', 'tester@vowen.dev'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  git(dir, ['config', 'tag.gpgsign', 'false'])
}

describe('lockfile discovery, byte-diff staging, and Cargo.lock edits', () => {
  it('finds tracked lockfiles, warns and skips Yarn 1, and throws on missing binary', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockfile-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    writeFileSync(path.join(dir, 'yarn.lock'), '# yarn lockfile v1\n')

    const warnings: string[] = []
    const found = await findTrackedLockfiles(
      dir,
      dir,
      message => warnings.push(message),
      {
        isTracked: async () => true,
        runCommand: async (_cwd, binary) =>
          binary === 'yarn'
            ? { code: 0, stdout: '1.22.22', stderr: '' }
            : { code: 0, stdout: '12.0.0', stderr: '' },
      },
    )
    assert.equal(found.length, 1)
    assert.equal(found[0]?.binary, 'pnpm')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /Yarn 1 cannot update/)

    await assert.rejects(
      () =>
        findTrackedLockfiles(dir, dir, () => undefined, {
          isTracked: async () => true,
          runCommand: async () => ({ code: 127, stdout: '', stderr: '' }),
        }),
      /Missing "pnpm" binary/,
    )
  })

  it('deduplicates binary runs and returns only byte-changed lockfiles', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-diff-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bunLock = path.join(dir, 'bun.lock')
    const bunLockb = path.join(dir, 'bun.lockb')
    writeFileSync(bunLock, 'before\n')
    writeFileSync(bunLockb, 'same\n')

    let runCount = 0
    const result = await refreshLockfilesWithByteDiff(
      dir,
      [
        { file: bunLock, binary: 'bun', args: ['install', '--lockfile-only'] },
        { file: bunLockb, binary: 'bun', args: ['install', '--lockfile-only'] },
      ],
      {
        runCommand: async () => {
          runCount += 1
          writeFileSync(bunLock, 'after\n')
          return { code: 0, stdout: '', stderr: '' }
        },
      },
    )
    assert.equal(runCount, 1)
    assert.deepEqual(result.changedFiles, [bunLock])
  })

  it('plans Cargo.lock span changes for local crates without touching external crates sharing the same name', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargolock-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const cargoLock = path.join(dir, 'Cargo.lock')
    writeFileSync(
      cargoLock,
      '\uFEFF' +
        [
          '[[package]]',
          'name = "core"',
          'version = "1.0.0"',
          '',
          '[[package]]',
          'name = "core"',
          'version = "0.9.0"',
          'source = "registry+https://github.com/rust-lang/crates.io-index"',
          '',
          '[[package]]',
          'name = "cli"',
          'version = "1.0.0"',
          'dependencies = [',
          '  "core 1.0.0",',
          '  "core 0.9.0",',
          '  "serde 1.0.200",',
          ']',
          '',
        ].join('\n'),
    )
    const planned = await planCargoLockChanges(
      dir,
      [{ lockDir: dir, name: 'core', nextVersion: '1.1.0' }],
      { isTracked: async () => true },
    )
    assert.deepEqual(planned, [
      [cargoLock, { path: ['package', 0, 'version'], value: '1.1.0' }],
      [
        cargoLock,
        { path: ['package', 2, 'dependencies', 0], value: 'core 1.1.0' },
      ],
    ])
  })
})

describe('executeBumpTransaction (transactional commit, byte-diff lockfiles, rollback, signals)', () => {
  it('commits edits + byte-changed lockfiles, skips unchanged lockfiles, and creates annotated tags', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tx-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    const pkgPath = path.join(dir, 'package.json')
    const lockChanged = path.join(dir, 'pnpm-lock.yaml')
    const lockSame = path.join(dir, 'package-lock.json')
    writeFileSync(pkgPath, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n')
    writeFileSync(lockChanged, 'version: 1.0.0\n')
    writeFileSync(lockSame, '{"version":"1.0.0"}\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'init'])
    const head = git(dir, ['rev-parse', 'HEAD'])

    const output = await executeBumpTransaction({
      top: dir,
      root: dir,
      head,
      edits: new Map([
        [pkgPath, '{\n  "name": "demo",\n  "version": "1.1.0"\n}\n'],
      ]),
      locks: [
        { file: lockChanged, binary: 'pnpm', args: ['install'] },
        { file: lockSame, binary: 'npm', args: ['install'] },
      ],
      message: 'chore: bump version to 1.1.0',
      tags: ['v1.1.0'],
      lockCommandRunner: async (_cwd, binary) => {
        if (binary === 'pnpm') {
          writeFileSync(lockChanged, 'version: 1.1.0\n')
        }
        return { code: 0, stdout: '', stderr: '' }
      },
    })

    assert.ok(output.commit)
    assert.notEqual(output.commit, head)
    assert.deepEqual(output.files, ['package.json', 'pnpm-lock.yaml'])
    assert.deepEqual(output.tags, ['v1.1.0'])
    assert.equal(git(dir, ['rev-parse', 'v1.1.0^{commit}']), output.commit)
  })

  it('rolls back files, commit, and tags completely on failure or SIGINT', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tx-rollback-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    const pkgPath = path.join(dir, 'package.json')
    const changelogPath = path.join(dir, 'CHANGELOG.md')
    const originalPkg = '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n'
    writeFileSync(pkgPath, originalPkg)
    git(dir, ['add', 'package.json'])
    git(dir, ['commit', '-m', 'init'])
    const head = git(dir, ['rev-parse', 'HEAD'])

    // Pre-create tag v1.1.0 so tagging fails AFTER commit -> must roll back commit + files!
    git(dir, ['tag', 'v1.1.0'])

    await assert.rejects(
      () =>
        executeBumpTransaction({
          top: dir,
          root: dir,
          head,
          edits: new Map([
            [pkgPath, '{\n  "name": "demo",\n  "version": "1.1.0"\n}\n'],
            [changelogPath, '# Changelog\n'],
          ]),
          message: 'chore: bump version to 1.1.0',
          tags: ['v1.1.0'],
        }),
      /The release was undone: no files, commits, or tags changed\./,
    )

    assert.equal(git(dir, ['rev-parse', 'HEAD']), head)
    assert.equal(readFileSync(pkgPath, 'utf8'), originalPkg)
    assert.equal(existsSync(changelogPath), false)

    // Test SIGINT interruption during lockfile refresh rolls back cleanly.
    const signals = new EventEmitter()
    const lockPath = path.join(dir, 'pnpm-lock.yaml')
    writeFileSync(lockPath, 'original\n')
    git(dir, ['add', 'pnpm-lock.yaml'])
    git(dir, ['commit', '-m', 'add lock'])
    const head2 = git(dir, ['rev-parse', 'HEAD'])

    await assert.rejects(
      () =>
        executeBumpTransaction({
          top: dir,
          root: dir,
          head: head2,
          edits: new Map([
            [pkgPath, '{\n  "name": "demo",\n  "version": "1.2.0"\n}\n'],
          ]),
          locks: [{ file: lockPath, binary: 'pnpm', args: ['install'] }],
          message: 'chore: bump version to 1.2.0',
          signalTarget: signals,
          lockCommandRunner: async () => {
            writeFileSync(lockPath, 'mutated\n')
            signals.emit('SIGINT')
            return { code: 0, stdout: '', stderr: '' }
          },
        }),
      error =>
        error instanceof BumpInterruptError &&
        error.signal === 'SIGINT' &&
        /The release was undone/.test(error.message),
    )

    assert.equal(readFileSync(pkgPath, 'utf8'), originalPkg)
    assert.equal(readFileSync(lockPath, 'utf8'), 'original\n')
    assert.equal(git(dir, ['rev-parse', 'HEAD']), head2)
  })

  it('prints explicit manual recovery commands when rollback itself fails', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tx-recover-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const pkgPath = path.join(dir, 'package.json')
    writeFileSync(pkgPath, '{"version":"1.0.0"}\n')

    const err = await executeBumpTransaction({
      top: dir,
      root: dir,
      head: 'aaaa1111',
      edits: new Map([[pkgPath, '{"version":"1.1.0"}\n']]),
      message: 'chore: bump version to 1.1.0',
      tags: ['v1.1.0'],
      gitExec: async args => {
        if (args[0] === 'add') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'commit') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'rev-list') {
          return { code: 0, stdout: 'bbbb2222\n' }
        }
        if (args[0] === 'tag' && args[1] === '--annotate') {
          return { code: 1, stdout: '', stderr: 'fatal: tag already exists' }
        }
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
          return { code: 0, stdout: 'bbbb2222\n' }
        }
        if (args[0] === 'reset' && args[1] === '--soft') {
          return { code: 1, stdout: '', stderr: 'fatal: index.lock exists' }
        }
        if (args[0] === 'merge-base') {
          return { code: 0, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
    }).catch(caught => caught as Error)

    assert.ok(err instanceof Error)
    assert.match(err.message, /The undo failed too:/)
    assert.match(err.message, /These parts of the release remain:/)
    assert.match(err.message, /commit bbbb2222/)
    assert.match(err.message, /To clean up by hand:/)
    assert.match(err.message, /git reset --soft aaaa1111/)
  })

  it('writeAndCommitBump unstages files and restores snapshots when git commit fails', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mw-unstage-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    initGitRepo(dir)

    const pkgPath = path.join(dir, 'package.json')
    const changelogPath = path.join(dir, 'CHANGELOG.md')
    const originalPkg = '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n'
    writeFileSync(pkgPath, originalPkg)
    git(dir, ['add', 'package.json'])
    git(dir, ['commit', '-m', 'init'])

    // Install a rejecting pre-commit hook so `git add` succeeds and `git commit` fails.
    const hooksDir = path.join(dir, '.git', 'hooks')
    mkdirSync(hooksDir, { recursive: true })
    const hookPath = path.join(hooksDir, 'pre-commit')
    writeFileSync(hookPath, '#!/bin/sh\necho "hook blocked" >&2\nexit 1\n')
    chmodSync(hookPath, 0o755)

    const outcome = await writeAndCommitBump({
      changelogPath,
      changelogText: '# Changelog\n\n## 1.1.0\n',
      commitMode: 'commit',
      layout: {
        kind: 'single',
        main: undefined,
        packages: [],
        repository: undefined,
        rootPath: dir,
        subject: undefined,
        versionSource: {
          name: 'demo',
          relManifestPath: 'package.json',
          version: '1.0.0',
        },
      },
      nextVersion: '1.1.0',
      packageJsonRaw: originalPkg,
      rootPath: dir,
    })

    assert.equal(outcome, 'failed')
    assert.equal(readFileSync(pkgPath, 'utf8'), originalPkg)
    assert.equal(existsSync(changelogPath), false)
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), '')
    assert.equal(git(dir, ['status', '--porcelain']), '')
  })
})
