import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'

import type * as PreMergeCommitModule from '../../../../../../template/base/universal/.git-hooks/vowen/pre-merge-commit.mts'
import type { IdentityPolicy } from '../../../../../../template/base/universal/.git-hooks/_shared/git-identity.mts'

const PRE_MERGE_COMMIT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../../template/base/universal/.git-hooks/vowen/pre-merge-commit.mts',
)

const gitLinesMockKey = '__vowenTestPreMergeGitLinesMock__'
let nextGitLinesImpl: (...args: string[]) => string[] = () => []
;(globalThis as Record<string, unknown>)[gitLinesMockKey] = (
  ...args: string[]
) => nextGitLinesImpl(...args)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../_shared/util.mts' &&
      context.parentURL?.includes(
        '/template/base/universal/.git-hooks/vowen/pre-merge-commit.mts',
      )
    ) {
      return {
        shortCircuit: true,
        url: 'mock:pre-merge-util',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:pre-merge-util') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function gitLines(...args) {
  return globalThis['${gitLinesMockKey}'](...args)
}`,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  findMergeCommitBlockers,
  findMergeIdentityBlockers,
  findMergeMessageAttribution,
  readPendingMergeMessage,
} =
  (await import('../../../../../../template/base/universal/.git-hooks/vowen/pre-merge-commit.mts')) as typeof PreMergeCommitModule

function initTempGitRepo(
  t: TestContext,
  options?: { name?: string; email?: string },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pre-merge-commit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const init = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)

  if (options?.name !== undefined) {
    spawnSync('git', ['config', 'user.name', options.name], { cwd: dir })
  }
  if (options?.email !== undefined) {
    spawnSync('git', ['config', 'user.email', options.email], { cwd: dir })
  }
  return dir
}

function runPreMergeHook(
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): { exitCode: number; logs: string[] } {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) {
        delete env[k]
      } else {
        env[k] = v
      }
    }
  }

  const res = spawnSync(process.execPath, [PRE_MERGE_COMMIT_PATH], {
    cwd,
    encoding: 'utf8',
    env,
  })
  assert.equal(res.error, undefined)
  assert.equal(typeof res.status, 'number')
  const logs = (res.stderr ?? '').split(/\r?\n/).filter(line => line.length > 0)
  return { exitCode: res.status, logs }
}

const samplePolicy: IdentityPolicy = {
  denyEmails: ['test@example.com'],
  denyNames: ['test'],
  canonical: { name: 'Alice Dev', email: 'alice@vowen.example' },
  aliases: [],
}

describe('pre-merge-commit hook', () => {
  it('readPendingMergeMessage handles missing, readable, and unreadable MERGE_MSG', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-merge-msg-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readPendingMergeMessage(dir), '')

    const mergeMsgPath = path.join(dir, 'MERGE_MSG')
    writeFileSync(mergeMsgPath, "Merge branch 'feat'\n")
    assert.equal(readPendingMergeMessage(dir), "Merge branch 'feat'\n")

    rmSync(mergeMsgPath)
    mkdirSync(mergeMsgPath)
    assert.equal(readPendingMergeMessage(dir), '')
  })

  it('findMergeMessageAttribution detects trailer and boilerplate attribution', () => {
    assert.equal(
      findMergeMessageAttribution("Merge branch 'main' into feat\n"),
      undefined,
    )

    const trailerMatch = findMergeMessageAttribution(
      'Merge feat\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
    )
    assert.ok(trailerMatch)
    assert.ok(trailerMatch.what.includes('Co-Authored-By: Claude'))
    assert.ok(trailerMatch.fix.includes('git merge --continue'))

    const boilerplateMatch = findMergeMessageAttribution(
      'Merge feat\n\nAssistant: transcript line\n',
    )
    assert.ok(boilerplateMatch)
    assert.ok(boilerplateMatch.what.includes('(the merge message)'))
  })

  it('findMergeIdentityBlockers checks author and committer and fails open on git var error', () => {
    nextGitLinesImpl = (_cmd, which) => {
      if (which === 'GIT_AUTHOR_IDENT') {
        return ['Alice Dev <alice@vowen.example> 1700000000 +0000']
      }
      return ['Alice Dev <alice@vowen.example> 1700000000 +0000']
    }
    assert.deepEqual(findMergeIdentityBlockers(samplePolicy), [])

    nextGitLinesImpl = (_cmd, which) => {
      if (which === 'GIT_AUTHOR_IDENT') {
        throw new Error('git var failed')
      }
      return []
    }
    assert.deepEqual(findMergeIdentityBlockers(samplePolicy), [])

    nextGitLinesImpl = (_cmd, which) => {
      if (which === 'GIT_AUTHOR_IDENT') {
        return ['Test <> 1700000000 +0000']
      }
      return ['<test@example.com> 1700000000 +0000']
    }
    const unsetFieldBlockers = findMergeIdentityBlockers(samplePolicy)
    assert.equal(unsetFieldBlockers.length, 2)
    assert.ok(
      unsetFieldBlockers[0]?.what.includes(
        'author is a placeholder/sandbox identity Test <(unset)>',
      ),
    )
    assert.ok(
      unsetFieldBlockers[1]?.what.includes(
        'committer is a placeholder/sandbox identity (unset) <test@example.com>',
      ),
    )

    nextGitLinesImpl = (_cmd, which) => {
      if (which === 'GIT_AUTHOR_IDENT') {
        return ['Test <test@example.com> 1700000000 +0000']
      }
      return ['Bob <bob@other.example> 1700000000 +0000']
    }
    const mixedBlockers = findMergeIdentityBlockers(samplePolicy)
    assert.equal(mixedBlockers.length, 2)
    assert.ok(
      mixedBlockers[0]?.what.includes(
        'author is a placeholder/sandbox identity Test <test@example.com>',
      ),
    )
    assert.ok(
      mixedBlockers[1]?.what.includes(
        'committer Bob <bob@other.example> is not on the allowed-author list',
      ),
    )

    const combined = findMergeCommitBlockers(
      'Co-Authored-By: Claude <noreply@anthropic.com>',
      samplePolicy,
    )
    assert.equal(combined.length, 3)

    const identityOnly = findMergeCommitBlockers('Clean merge', samplePolicy)
    assert.equal(identityOnly.length, 2)
  })

  it('exits 0 outside a git repository and in a clean merge repository', t => {
    const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-non-git-'))
    t.after(() => rmSync(nonGitDir, { recursive: true, force: true }))
    const nonGitRes = runPreMergeHook(nonGitDir)
    assert.equal(nonGitRes.exitCode, 0)

    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    mkdirSync(path.join(repo, '.config'), { recursive: true })
    writeFileSync(
      path.join(repo, '.config/git-authors.json'),
      JSON.stringify({
        canonical: { name: 'Alice Dev', email: 'alice@vowen.example' },
        denylist: { emails: ['test@example.com'], names: ['Test'] },
      }),
    )
    writeFileSync(path.join(repo, '.git/MERGE_MSG'), "Merge branch 'clean'\n")

    const cleanRes = runPreMergeHook(repo)
    assert.equal(cleanRes.exitCode, 0)
    assert.equal(cleanRes.logs.length, 0)
  })

  it('exits 1 and logs attribution and identity blockers in a real temp repo', t => {
    const repo = initTempGitRepo(t, {
      name: 'Test',
      email: 'test@example.com',
    })
    mkdirSync(path.join(repo, '.config'), { recursive: true })
    writeFileSync(
      path.join(repo, '.config/git-authors.json'),
      JSON.stringify({
        canonical: { name: 'Alice Dev', email: 'alice@vowen.example' },
        denylist: { emails: ['test@example.com'], names: ['Test'] },
      }),
    )
    writeFileSync(
      path.join(repo, '.git/MERGE_MSG'),
      "Merge branch 'ai'\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n",
    )

    const blockedRes = runPreMergeHook(repo)
    assert.equal(blockedRes.exitCode, 1)
    assert.ok(blockedRes.logs.some(l => l.includes('carries AI attribution')))
    assert.ok(
      blockedRes.logs.some(l =>
        l.includes('author is a placeholder/sandbox identity'),
      ),
    )
    assert.ok(
      blockedRes.logs.some(l =>
        l.includes('committer is a placeholder/sandbox identity'),
      ),
    )
  })
})
