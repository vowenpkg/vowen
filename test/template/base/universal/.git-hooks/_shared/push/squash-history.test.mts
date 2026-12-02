import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  isSquashHistoryRepo,
  REMOTE_REPO_RE,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/push/squash-history.mts'

function initGitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  return realpathSync(dir)
}

test('REMOTE_REPO_RE extracts repository names from SSH and HTTPS remotes', () => {
  assert.equal(
    REMOTE_REPO_RE.exec('https://github.com/org/vowen.git')?.groups?.['repo'],
    'vowen',
  )
  assert.equal(
    REMOTE_REPO_RE.exec('git@github.com:org/my-repo')?.groups?.['repo'],
    'my-repo',
  )
  assert.equal(REMOTE_REPO_RE.exec('plainname'), null)
})

test('isSquashHistoryRepo returns false outside a git repository', t => {
  const previousCwd = process.cwd()
  const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-non-git-'))
  t.after(() => {
    process.chdir(previousCwd)
    rmSync(nonGitDir, { recursive: true, force: true })
  })

  process.chdir(nonGitDir)
  assert.equal(isSquashHistoryRepo(), false)
})

test('isSquashHistoryRepo falls back to directory basename and reads fallback roster', t => {
  const previousCwd = process.cwd()
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-squash-basename-'))
  t.after(() => {
    process.chdir(previousCwd)
    rmSync(baseDir, { recursive: true, force: true })
  })

  const repoDir = initGitRepo(path.join(baseDir, 'demo-repo'))
  const fallbackRoster = path.join(
    repoDir,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  mkdirSync(path.dirname(fallbackRoster), { recursive: true })
  writeFileSync(
    fallbackRoster,
    JSON.stringify({
      repos: [{ name: 'demo-repo', optIns: ['squash-history'] }],
    }),
  )

  process.chdir(repoDir)
  assert.equal(isSquashHistoryRepo(), true)
})

test('isSquashHistoryRepo handles malformed rosters, missing optIns, and missing entries', t => {
  const previousCwd = process.cwd()
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-squash-edge-'))
  t.after(() => {
    process.chdir(previousCwd)
    rmSync(baseDir, { recursive: true, force: true })
  })

  const repoDir = initGitRepo(path.join(baseDir, 'repo'))
  execFileSync(
    'git',
    ['remote', 'add', 'origin', 'https://github.com/org/target-repo.git'],
    { cwd: repoDir, stdio: 'ignore' },
  )

  process.chdir(repoDir)
  assert.equal(isSquashHistoryRepo(), false)

  const primaryRoster = path.join(
    repoDir,
    'packages/ai/catalog/skills/vowen/_shared/vowen-repos.json',
  )
  const fallbackRoster = path.join(
    repoDir,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  mkdirSync(path.dirname(primaryRoster), { recursive: true })
  mkdirSync(path.dirname(fallbackRoster), { recursive: true })

  writeFileSync(primaryRoster, '{not-valid-json')
  writeFileSync(fallbackRoster, JSON.stringify({}))
  assert.equal(isSquashHistoryRepo(), false)

  writeFileSync(
    primaryRoster,
    JSON.stringify({
      repos: [{ name: 'target-repo' }],
    }),
  )
  assert.equal(isSquashHistoryRepo(), false)
})
