import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { WorkItem } from '../../../../../.vowen/scripts/lockstep/assist/contract.mts'
import {
  copyTracked,
  copyUpstream,
} from '../../../../../.vowen/scripts/lockstep/assist/copy.mts'

function runGit(cwd: string, args: string[]): string {
  const result = nodeSpawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function initGitRepo(dir: string): void {
  runGit(dir, ['init', '--quiet'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
}

test('copyTracked copies tracked non-upstream files and skips upstream/', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-copy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repo = path.join(root, 'repo')
  const dest = path.join(root, 'dest')
  mkdirSync(path.join(repo, 'src'), { recursive: true })
  mkdirSync(path.join(repo, 'upstream', 'dep'), { recursive: true })
  mkdirSync(dest, { recursive: true })

  initGitRepo(repo)
  writeFileSync(path.join(repo, 'src', 'index.mts'), 'export const x = 1\n')
  writeFileSync(path.join(repo, 'upstream', 'dep', 'ignored.js'), 'ignored\n')
  writeFileSync(path.join(repo, 'untracked.txt'), 'untracked\n')
  runGit(repo, ['add', 'src/index.mts', 'upstream/dep/ignored.js'])
  runGit(repo, ['commit', '--quiet', '-m', 'init'])

  await copyTracked(repo, dest)

  assert.equal(
    readFileSync(path.join(dest, 'src', 'index.mts'), 'utf8'),
    'export const x = 1\n',
  )
  assert.equal(
    existsSync(path.join(dest, 'upstream', 'dep', 'ignored.js')),
    false,
  )
  assert.equal(existsSync(path.join(dest, 'untracked.txt')), false)
})

test('copyUpstream validates declared upstream and materializes sparseCone entries with file modes', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-copy-up-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repo = path.join(root, 'repo')
  const upstreamDir = path.join(repo, 'upstream', 'dep')
  const dest = path.join(root, 'dest')
  mkdirSync(path.join(upstreamDir, 'pkg', 'bin'), { recursive: true })
  mkdirSync(dest, { recursive: true })

  initGitRepo(upstreamDir)
  writeFileSync(path.join(upstreamDir, 'pkg', 'lib.js'), 'module.exports = 1\n')
  const binFile = path.join(upstreamDir, 'pkg', 'bin', 'cli.sh')
  writeFileSync(binFile, '#!/bin/sh\necho ok\n')
  chmodSync(binFile, 0o755)
  writeFileSync(path.join(upstreamDir, 'other.txt'), 'not in cone\n')
  runGit(upstreamDir, ['add', '.'])
  runGit(upstreamDir, ['commit', '--quiet', '-m', 'upstream init'])
  const targetSha = runGit(upstreamDir, ['rev-parse', 'HEAD'])

  writeFileSync(
    path.join(repo, 'lockstep.json'),
    JSON.stringify({
      upstreams: {
        dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
      },
      rows: [],
    }),
    'utf8',
  )

  const baseInput: WorkItem = {
    version: 1,
    row: {
      id: 'row-1',
      kind: 'file-fork',
      materialization: 'sparse',
      upstream: 'dep',
      baseSha: targetSha,
      targetSha,
      localAreas: ['src/lib.mts'],
      testAreas: ['test/lib.test.mts'],
      deviations: ['port'],
      sparseCone: ['pkg'],
    },
    evidence: [],
    truncated: false,
  }

  await copyUpstream(repo, dest, baseInput)

  assert.equal(
    readFileSync(path.join(dest, 'upstream', 'dep', 'pkg', 'lib.js'), 'utf8'),
    'module.exports = 1\n',
  )
  const copiedBin = path.join(dest, 'upstream', 'dep', 'pkg', 'bin', 'cli.sh')
  assert.equal(readFileSync(copiedBin, 'utf8'), '#!/bin/sh\necho ok\n')
  assert.equal(statSync(copiedBin).mode & 0o111, 0o111)
  assert.equal(
    existsSync(path.join(dest, 'upstream', 'dep', 'other.txt')),
    false,
  )

  await assert.rejects(
    copyUpstream(repo, dest, {
      ...baseInput,
      row: { ...baseInput.row, upstream: 'missing-upstream' },
    }),
    /The selected upstream is not declared/,
  )
})
