import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'

const COMMIT_MSG_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../../template/base/universal/.git-hooks/vowen/commit-msg.mts',
)

function initTempGitRepo(
  t: TestContext,
  options?: { name?: string; email?: string },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-commit-msg-'))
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

function runCommitMsgHook(
  repoDir: string,
  commitMsgFile?: string,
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

  const args =
    commitMsgFile === undefined
      ? [COMMIT_MSG_PATH]
      : [COMMIT_MSG_PATH, commitMsgFile]

  const res = spawnSync(process.execPath, args, {
    cwd: repoDir,
    encoding: 'utf8',
    env,
  })
  assert.equal(res.error, undefined)
  assert.equal(typeof res.status, 'number')
  const logs = (res.stderr ?? '').split(/\r?\n/).filter(line => line.length > 0)
  return { exitCode: res.status, logs }
}

function stageFile(repoDir: string, relPath: string, content: string): void {
  const full = path.join(repoDir, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content)
  const res = spawnSync('git', ['add', '-f', relPath], {
    cwd: repoDir,
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr)
}

describe('commit-msg hook', () => {
  it('passes valid commit with allowed files, clean message, and valid author', t => {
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

    stageFile(repo, 'src/clean.ts', 'export const ok = 1\n')
    stageFile(repo, 'test/ignored.test.mts', 'sktsec_ignored_in_test\n')
    stageFile(repo, 'empty.txt', '')
    stageFile(repo, '.env.example', 'FOO=bar\n')

    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(msgFile, 'feat(core): add clean feature\n')

    const { exitCode, logs } = runCommitMsgHook(repo, msgFile)
    assert.equal(exitCode, 0)
    assert.equal(logs.length, 0)
  })

  it('passes auto-generated Merge subjects and missing commitMsgFile arg', t => {
    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(msgFile, 'Merge branch main into feature\n')

    const mergeRes = runCommitMsgHook(repo, msgFile)
    assert.equal(mergeRes.exitCode, 0)

    const noArgRes = runCommitMsgHook(repo, undefined)
    assert.equal(noArgRes.exitCode, 0)

    const missingFileRes = runCommitMsgHook(
      repo,
      path.join(repo, 'DOES_NOT_EXIST'),
    )
    assert.equal(missingFileRes.exitCode, 0)
  })

  it('blocks staged API keys and non-template .env files', t => {
    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    const fakeVowenKey = ['sktsec', 'z9x8c7v6b5n4m3k2'].join('_')
    stageFile(repo, 'src/leak.ts', `export const k = '${fakeVowenKey}'\n`)
    stageFile(repo, 'config/.env.local', 'SECRET=123\n')

    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(msgFile, 'fix(sec): test staged leak detection\n')

    const { exitCode, logs } = runCommitMsgHook(repo, msgFile)
    assert.equal(exitCode, 1)
    assert.ok(logs.some(l => l.includes('Potential API key detected')))
    assert.ok(logs.some(l => l.includes('.env file in commit!')))
    assert.ok(
      logs.some(l => l.includes('Commit blocked by security validation')),
    )
  })

  it('blocks Linear refs, duplicate external issue refs, bad subject format, and GitHub tokens', t => {
    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    const ghToken = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_')
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(
      msgFile,
      [
        'not conventional ENG-123 octocat/hello#9 octocat/hello#9',
        '',
        `token ${ghToken}`,
      ].join('\n'),
    )

    const { exitCode, logs } = runCommitMsgHook(repo, msgFile)
    assert.equal(exitCode, 1)
    assert.ok(logs.some(l => l.includes('Linear issue(s):')))
    assert.ok(logs.some(l => l.includes('ENG-123')))
    assert.ok(logs.some(l => l.includes('non-example-org GitHub issue/PR:')))
    assert.equal(
      logs.filter(l => l.trim().endsWith('octocat/hello#9')).length,
      1,
    )
    assert.ok(logs.some(l => l.includes('not Conventional Commits format')))
    assert.ok(logs.some(l => l.includes('potential GitHub token:')))
  })

  it('auto-strips AI attribution and scan labels in one rewrite', t => {
    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(
      msgFile,
      [
        'fix(scan): handle B5 edge case',
        '',
        'Co-Authored-By: Claude <noreply@anthropic.com>',
        '',
      ].join('\n'),
    )

    const { exitCode, logs } = runCommitMsgHook(repo, msgFile)
    assert.equal(exitCode, 0)
    assert.ok(logs.some(l => l.includes('Auto-stripped 1 AI attribution')))
    assert.ok(logs.some(l => l.includes('Auto-stripped 1 scan-report label')))

    const rewritten = readFileSync(msgFile, 'utf8')
    assert.equal(rewritten.includes('Co-Authored-By'), false)
    assert.equal(rewritten.includes('B5'), false)
    assert.ok(rewritten.includes('fix(scan): handle edge case'))

    writeFileSync(msgFile, 'Co-Authored-By: Claude <noreply@anthropic.com>\n')
    const aiOnlyRes = runCommitMsgHook(repo, msgFile)
    assert.equal(aiOnlyRes.exitCode, 1)
    assert.ok(
      aiOnlyRes.logs.some(l => l.includes('Auto-stripped 1 AI attribution')),
    )
    assert.equal(
      aiOnlyRes.logs.some(l => l.includes('Auto-stripped 1 scan-report label')),
      false,
    )

    writeFileSync(msgFile, 'fix(scan): handle H3 edge case\n')
    const labelOnlyRes = runCommitMsgHook(repo, msgFile)
    assert.equal(labelOnlyRes.exitCode, 0)
    assert.equal(
      labelOnlyRes.logs.some(l => l.includes('Auto-stripped 1 AI attribution')),
      false,
    )
    assert.ok(
      labelOnlyRes.logs.some(l =>
        l.includes('Auto-stripped 1 scan-report label'),
      ),
    )
  })

  it('blocks empty and placeholder commit subjects', t => {
    const repo = initTempGitRepo(t, {
      name: 'Alice Dev',
      email: 'alice@vowen.example',
    })
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')

    writeFileSync(msgFile, '\n# comment only\n')
    const emptyRes = runCommitMsgHook(repo, msgFile)
    assert.equal(emptyRes.exitCode, 1)
    assert.ok(
      emptyRes.logs.some(l => l.includes('the commit message is empty')),
    )

    writeFileSync(msgFile, 'wip\n')
    const placeholderRes = runCommitMsgHook(repo, msgFile)
    assert.equal(placeholderRes.exitCode, 1)
    assert.ok(
      placeholderRes.logs.some(l => l.includes('placeholder subject "wip"')),
    )
  })

  it('blocks denied identities and non-allowlisted identities for author and committer', t => {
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
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(msgFile, 'chore: verify identity checks\n')

    const deniedRes = runCommitMsgHook(repo, msgFile)
    assert.equal(deniedRes.exitCode, 1)
    assert.ok(
      deniedRes.logs.some(l =>
        l.includes('author is a placeholder/sandbox identity'),
      ),
    )
    assert.ok(
      deniedRes.logs.some(l =>
        l.includes('committer is a placeholder/sandbox identity'),
      ),
    )

    spawnSync('git', ['config', 'user.name', 'Bob'], { cwd: repo })
    spawnSync('git', ['config', 'user.email', 'bob@other.example'], {
      cwd: repo,
    })

    const notAllowedRes = runCommitMsgHook(repo, msgFile)
    assert.equal(notAllowedRes.exitCode, 1)
    assert.ok(
      notAllowedRes.logs.some(l =>
        l.includes(
          'author Bob <bob@other.example> is not on the allowed-author list',
        ),
      ),
    )
    assert.ok(
      notAllowedRes.logs.some(l =>
        l.includes(
          'committer Bob <bob@other.example> is not on the allowed-author list',
        ),
      ),
    )
  })

  it('fails open when git var cannot determine author or committer identity', t => {
    const repo = initTempGitRepo(t)
    const msgFile = path.join(repo, 'COMMIT_EDITMSG')
    writeFileSync(msgFile, 'chore: handle missing git identity\n')

    const { exitCode } = runCommitMsgHook(repo, msgFile, {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
      EMAIL: undefined,
    })
    assert.equal(exitCode, 0)
  })
})
