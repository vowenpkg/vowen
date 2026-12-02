import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'

const PRE_COMMIT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../../template/base/universal/.git-hooks/vowen/pre-commit.mts',
)

function runGit(
  cwd: string,
  args: string[],
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(res.error, undefined)
  assert.equal(typeof res.status, 'number')
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

function initTempGitRepo(
  t: TestContext,
  options?: { signing?: boolean; initialCommit?: boolean },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pre-commit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const init = runGit(dir, ['init'])
  assert.equal(init.status, 0, init.stderr)
  runGit(dir, ['config', 'user.name', 'Alice Dev'])
  runGit(dir, ['config', 'user.email', 'alice@vowen.example'])

  if (options?.signing) {
    runGit(dir, ['config', 'commit.gpgsign', 'true'])
    runGit(dir, ['config', 'user.signingkey', 'ABC12345'])
  } else {
    runGit(dir, ['config', 'commit.gpgsign', 'false'])
  }

  if (options?.initialCommit) {
    writeFileSync(path.join(dir, 'README.md'), '# init\n')
    runGit(dir, ['add', 'README.md'])
    const commit = runGit(dir, [
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--no-verify',
      '-m',
      'chore: initial',
    ])
    assert.equal(commit.status, 0, commit.stderr)
  }

  return dir
}

function stageFile(repoDir: string, relPath: string, content: string): void {
  const full = path.join(repoDir, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content)
  const res = runGit(repoDir, ['add', '-f', relPath])
  assert.equal(res.status, 0, res.stderr)
}

function runPreCommitHook(
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): { exitCode: number; logs: string[] } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  delete env['VOWEN_PRE_COMMIT_ALLOW_UNSIGNED']
  delete env['VOWEN_PRE_COMMIT_ALLOW_CANONICAL_FORK']
  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      if (v === undefined) {
        delete env[k]
      } else {
        env[k] = v
      }
    }
  }

  const res = spawnSync(process.execPath, [PRE_COMMIT_PATH], {
    cwd,
    encoding: 'utf8',
    env,
  })
  assert.equal(res.error, undefined)
  assert.equal(typeof res.status, 'number')
  const logs = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
    .split(/\r?\n/)
    .filter(line => line.length > 0)
  return { exitCode: res.status, logs }
}

describe('pre-commit hook', () => {
  it('passes cleanly on valid staged files, exempt paths, and clean configs', t => {
    const repo = initTempGitRepo(t, { signing: true })

    stageFile(repo, '.gitattributes', 'bin/*.js text eol=lf\n')
    stageFile(repo, 'bin/cli.js', '#!/usr/bin/env node\nconsole.log(1)\n')
    stageFile(
      repo,
      'package.json',
      JSON.stringify({ name: 'demo', bin: { demo: 'bin/cli.js' } }, null, 2),
    )
    stageFile(
      repo,
      'pnpm-workspace.yaml',
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2026-01-01 | removable: 2026-01-08',
        '  - foo@1.0.0',
        '',
      ].join('\n'),
    )
    stageFile(repo, '.env.example', 'TOKEN=placeholder\n')
    stageFile(repo, '.env.precommit', 'MODE=local\n')
    stageFile(repo, '.env.test', 'NODE_ENV=test\n')
    stageFile(repo, 'test-output.log', 'ok\n')
    stageFile(repo, 'CHANGELOG.md', 'Run npx something in docs\n')
    stageFile(
      repo,
      '.claude/hooks/vowen/_dist/vowen-pack.generated.cjs',
      'const cmd = "npx foo"\n',
    )
    stageFile(repo, 'scripts/tool.ts', 'console.log("allowed in scripts")\n')
    stageFile(repo, 'bootstrap/init.ts', 'console.log("allowed")\n')
    stageFile(repo, 'src/logger/index.ts', 'console.log("logger impl")\n')
    stageFile(repo, 'packages/vendor/lib.ts', 'console.log("vendored")\n')
    stageFile(
      repo,
      'template/base/universal/.git-hooks/helper.ts',
      'console.log("hook template")\n',
    )
    stageFile(repo, '.claude/hooks/helper.ts', 'console.log("claude hook")\n')
    stageFile(repo, 'src/plain.js', 'console.log("non-ts file")\n')
    stageFile(repo, 'docs/guide.md', '# Guide\n\n```sh\npnpm add foo\n```\n')
    stageFile(repo, 'src/clean.ts', 'export const ok = 1\n')
    stageFile(repo, 'test/ignored.test.mts', 'const x = "/Users/bob/file"\n')

    const { exitCode, logs } = runPreCommitHook(repo)
    assert.equal(exitCode, 0, logs.join('\n'))
  })

  it('refuses catastrophic mass deletion when >= 50 tracked files are deleted', t => {
    const repo = initTempGitRepo(t, { signing: true })
    for (let i = 0; i < 52; i += 1) {
      stageFile(repo, `files/f${i}.txt`, `content ${i}\n`)
    }
    const commit = runGit(repo, [
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--no-verify',
      '-m',
      'chore: seed files',
    ])
    assert.equal(commit.status, 0, commit.stderr)

    for (let i = 0; i < 52; i += 1) {
      unlinkSync(path.join(repo, `files/f${i}.txt`))
    }
    runGit(repo, ['add', '-u'])

    const { exitCode, logs } = runPreCommitHook(repo)
    assert.equal(exitCode, 1)
    assert.ok(logs.some(l => l.includes('catastrophic mass deletion staged')))
  })

  it('handles empty staged index, merge-in-progress, and non-catastrophic pure deletions', t => {
    const repo = initTempGitRepo(t, { signing: true, initialCommit: true })
    for (let i = 0; i < 4; i += 1) {
      stageFile(repo, `keep/k${i}.txt`, `k${i}\n`)
    }
    runGit(repo, [
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--no-verify',
      '-m',
      'chore: add four files',
    ])

    const emptyRes = runPreCommitHook(repo)
    assert.equal(emptyRes.exitCode, 1)
    assert.ok(emptyRes.logs.some(l => l.includes('the staged index is empty')))

    const gitDir = runGit(repo, ['rev-parse', '--git-dir']).stdout.trim()
    const headSha = runGit(repo, ['rev-parse', 'HEAD']).stdout.trim()
    const mergeHead = path.resolve(repo, gitDir, 'MERGE_HEAD')
    writeFileSync(mergeHead, `${headSha}\n`)
    const mergeRes = runPreCommitHook(repo)
    assert.equal(mergeRes.exitCode, 0, mergeRes.logs.join('\n'))
    unlinkSync(mergeHead)

    unlinkSync(path.join(repo, 'keep/k0.txt'))
    runGit(repo, ['add', '-u'])
    const pureDeleteRes = runPreCommitHook(repo)
    assert.equal(pureDeleteRes.exitCode, 0, pureDeleteRes.logs.join('\n'))
  })

  it('checks staged CLI bins for eol=lf and tolerates malformed package.json', t => {
    const repo = initTempGitRepo(t, { signing: true })

    stageFile(repo, 'package.json', '{not valid json')
    const malformedRes = runPreCommitHook(repo)
    assert.equal(malformedRes.exitCode, 0)

    const bins: Record<string, string> = {}
    for (let i = 0; i < 10; i += 1) {
      bins[`cmd${i}`] = `bin/c${i}.js`
      stageFile(repo, `bin/c${i}.js`, '#!/usr/bin/env node\n')
    }
    stageFile(repo, 'package.json', JSON.stringify({ name: 'bins', bin: bins }))
    const missingEolRes = runPreCommitHook(repo)
    assert.equal(missingEolRes.exitCode, 1)
    assert.ok(
      missingEolRes.logs.some(l =>
        l.includes('CLI bins without staged eol=lf attributes'),
      ),
    )
    assert.ok(missingEolRes.logs.some(l => l.includes('…and 2 more')))

    stageFile(
      repo,
      'package.json',
      JSON.stringify({ name: 'bad-bin', bin: '../outside.js' }),
    )
    const outsideRes = runPreCommitHook(repo)
    assert.equal(outsideRes.exitCode, 1)
    assert.ok(outsideRes.logs.some(l => l.includes('"../outside.js"')))
  })

  it('refuses staged handoff documents', t => {
    const repo = initTempGitRepo(t, { signing: true })
    stageFile(repo, 'docs/work-handoff.md', '# Handoff\n')

    const { exitCode, logs } = runPreCommitHook(repo)
    assert.equal(exitCode, 1)
    assert.ok(
      logs.some(l => l.includes('Refusing to commit staged handoff documents')),
    )
    assert.ok(logs.some(l => l.includes('docs/work-handoff.md')))
  })

  it('enforces linked agent worktree scope registration and warns on out-of-scope paths', t => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wt-parent-'))
    t.after(() => rmSync(baseDir, { recursive: true, force: true }))

    const mainRepo = path.join(baseDir, 'main')
    mkdirSync(mainRepo)
    assert.equal(runGit(mainRepo, ['init']).status, 0)
    runGit(mainRepo, ['config', 'user.name', 'Alice Dev'])
    runGit(mainRepo, ['config', 'user.email', 'alice@vowen.example'])
    runGit(mainRepo, ['config', 'commit.gpgsign', 'true'])
    runGit(mainRepo, ['config', 'user.signingkey', 'ABC12345'])
    writeFileSync(path.join(mainRepo, 'README.md'), '# root\n')
    runGit(mainRepo, ['add', 'README.md'])
    assert.equal(
      runGit(mainRepo, [
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--no-verify',
        '-m',
        'init',
      ]).status,
      0,
    )

    const wtDir = path.join(baseDir, 'wt-agent')
    const wtAdd = runGit(mainRepo, [
      'worktree',
      'add',
      '-b',
      'agent/demo',
      wtDir,
    ])
    assert.equal(wtAdd.status, 0, wtAdd.stderr)

    stageFile(wtDir, 'src/allowed/a.ts', 'export const a = 1\n')
    const unregisteredRes = runPreCommitHook(wtDir)
    assert.equal(unregisteredRes.exitCode, 1)
    assert.ok(
      unregisteredRes.logs.some(l =>
        l.includes('unregistered linked worktree'),
      ),
    )

    const wtGitDir = runGit(wtDir, [
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
    ]).stdout.trim()
    writeFileSync(
      path.join(wtGitDir, 'vowen-agent-worktree.json'),
      JSON.stringify({
        version: 1,
        agent: 'maple',
        feature: 'demo-feature',
        paths: ['src/allowed'],
      }),
    )

    const inScopeRes = runPreCommitHook(wtDir)
    assert.equal(inScopeRes.exitCode, 0)

    for (let i = 0; i < 9; i += 1) {
      stageFile(wtDir, `other/f${i}.ts`, `export const f${i} = ${i}\n`)
    }
    const outOfScopeRes = runPreCommitHook(wtDir)
    assert.equal(outOfScopeRes.exitCode, 0)
    assert.ok(
      outOfScopeRes.logs.some(l =>
        l.includes('outside this feature worktree scope'),
      ),
    )
    assert.ok(outOfScopeRes.logs.some(l => l.includes('…and 1 more')))
  })

  it('enforces signing config states and respects unsigned bypass', t => {
    const repo = initTempGitRepo(t, { signing: false })
    stageFile(repo, 'src/a.ts', 'export const a = 1\n')

    runGit(repo, ['config', '--unset', 'commit.gpgsign'])
    const unsetGpg = runPreCommitHook(repo)
    assert.equal(unsetGpg.exitCode, 1)
    assert.ok(unsetGpg.logs.some(l => l.includes('current: (unset)')))

    runGit(repo, ['config', 'commit.gpgsign', 'false'])
    const falseGpg = runPreCommitHook(repo)
    assert.equal(falseGpg.exitCode, 1)
    assert.ok(falseGpg.logs.some(l => l.includes('current: false')))

    runGit(repo, ['config', 'commit.gpgsign', 'true'])
    const missingKey = runPreCommitHook(repo)
    assert.equal(missingKey.exitCode, 1)
    assert.ok(
      missingKey.logs.some(l => l.includes('user.signingkey is not set')),
    )

    const bypassed = runPreCommitHook(repo, {
      VOWEN_PRE_COMMIT_ALLOW_UNSIGNED: '1',
    })
    assert.equal(bypassed.exitCode, 0)
  })

  it('blocks .DS_Store, log files, and non-template .env files', t => {
    const repo = initTempGitRepo(t, { signing: true })
    stageFile(repo, 'sub/.DS_Store', 'junk')
    stageFile(repo, 'logs/app.log', 'line\n')
    stageFile(repo, 'config/.env.local', 'SECRET=1\n')

    const { exitCode, logs } = runPreCommitHook(repo)
    assert.equal(exitCode, 1)
    assert.ok(logs.some(l => l.includes('.DS_Store file detected!')))
    assert.ok(logs.some(l => l.includes('Log file detected!')))
    assert.ok(logs.some(l => l.includes('.env file detected!')))
    assert.ok(
      logs.some(l => l.includes('Security check failed with 3 error(s)')),
    )
  })

  it('detects personal paths, API key warnings, AWS/GitHub/private-key secrets, and skips empty files', t => {
    const repo = initTempGitRepo(t, { signing: true })

    stageFile(repo, 'src/empty.ts', '')
    stageFile(repo, 'src/empty.md', '')
    stageFile(repo, 'package.json', '')
    stageFile(
      repo,
      'src/personal.ts',
      `const homeDir = '${'/Users'}/alice/workspace/project'\n`,
    )
    const fakeVowenKey = ['sktsec', 'z9x8c7v6b5n4m3k2'].join('_')
    stageFile(repo, 'src/api.ts', `const key = '${fakeVowenKey}'\n`)

    const fakeAws = ['AKIA', 'Q9W8E7R6T5Y4U3I2'].join('')
    const fakeGh = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_')
    const fakePk = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('')
    stageFile(
      repo,
      'src/secrets.ts',
      [
        `export const aws = '${fakeAws}'`,
        `export const gh = '${fakeGh}'`,
        `export const pk = '${fakePk}'`,
      ].join('\n'),
    )

    const { exitCode, logs } = runPreCommitHook(repo)
    assert.equal(exitCode, 1)
    assert.ok(logs.some(l => l.includes('Hardcoded personal path found in:')))
    assert.ok(logs.some(l => l.includes('fix:')))
    assert.ok(logs.some(l => l.includes('Potential API key found in:')))
    assert.ok(logs.some(l => l.includes('Potential AWS credentials found in:')))
    assert.ok(logs.some(l => l.includes('Potential GitHub token found in:')))
    assert.ok(logs.some(l => l.includes('Private key found in:')))
  })

  it('detects pnpm.overrides, soak-exclude missing dates, npx usage, logger leaks, and cross-repo paths', t => {
    const repo = initTempGitRepo(t, { signing: true })

    stageFile(
      repo,
      'package.json',
      JSON.stringify(
        { name: 'ov', pnpm: { overrides: { lodash: '4.17.21' } } },
        null,
        2,
      ),
    )
    stageFile(
      repo,
      'pnpm-workspace.yaml',
      ['minimumReleaseAgeExclude:', '  - pkg-a@1.0.0', ''].join('\n'),
    )
    stageFile(repo, 'src/runner.ts', "const cmd = 'npx some-pkg'\n")
    stageFile(repo, 'src/leak.ts', "console.log('hi')\n")
    stageFile(
      repo,
      'src/escape.ts',
      "import foo from '../../other-repo/index.mjs'\nexport { foo }\n",
    )

    const singleRes = runPreCommitHook(repo)
    assert.equal(singleRes.exitCode, 1)
    assert.ok(singleRes.logs.some(l => l.includes('pnpm.overrides found in:')))
    assert.ok(
      singleRes.logs.some(l =>
        l.includes('1 soak-bypass entry in pnpm-workspace.yaml'),
      ),
    )
    assert.ok(singleRes.logs.some(l => l.includes('npx/dlx usage found in:')))
    assert.ok(
      singleRes.logs.some(l => l.includes('direct stream write found in:')),
    )
    assert.ok(
      singleRes.logs.some(l =>
        l.includes('cross-repo path reference found in:'),
      ),
    )

    stageFile(
      repo,
      'pnpm-workspace.yaml',
      [
        'minimumReleaseAgeExclude:',
        '  - pkg-a@1.0.0',
        '  - pkg-b@2.0.0',
        '',
      ].join('\n'),
    )
    const pluralRes = runPreCommitHook(repo)
    assert.equal(pluralRes.exitCode, 1)
    assert.ok(
      pluralRes.logs.some(l =>
        l.includes('2 soak-bypass entries in pnpm-workspace.yaml'),
      ),
    )
  })

  it('emits warnings for docs pnpm-first, PR-process comments, oxlint rule wiring, and blocks canonical forks', t => {
    const repo = initTempGitRepo(t, { signing: true })

    stageFile(
      repo,
      'README.md',
      ['# Demo', '', '```sh', 'npm install demo-pkg', '```', ''].join('\n'),
    )
    stageFile(
      repo,
      'src/comment.ts',
      ['// step 4 of the perf quest (#5419)', 'export const x = 1', ''].join(
        '\n',
      ),
    )
    stageFile(
      repo,
      '.vowen/scripts/sync/oxlint-rules.mts',
      "import { writeSync } from 'node:fs'\nwriteSync(2, 'drift line 1\\ndrift line 2\\n')\nprocess.exit(1)\n",
    )
    stageFile(
      repo,
      '.config/oxlint-plugin/rules/sample.mts',
      'export const rule = {}\n',
    )
    stageFile(
      repo,
      '.gitattributes',
      'canonical/managed.txt linguist-generated=true\n',
    )
    stageFile(repo, 'canonical/managed.txt', 'forked content\n')

    const blocked = runPreCommitHook(repo)
    assert.equal(blocked.exitCode, 1)
    assert.ok(
      blocked.logs.some(l =>
        l.includes('docs without pnpm-first install command:'),
      ),
    )
    assert.ok(
      blocked.logs.some(l =>
        l.includes('PR-process / step-N reference in comment(s)'),
      ),
    )
    assert.ok(
      blocked.logs.some(l =>
        l.includes('oxlint plugin rule wiring is out of sync'),
      ),
    )
    assert.ok(
      blocked.logs.some(l =>
        l.includes('vowen-canonical path forked outside the sync:'),
      ),
    )

    const bypassed = runPreCommitHook(repo, {
      VOWEN_PRE_COMMIT_ALLOW_CANONICAL_FORK: '1',
    })
    assert.equal(bypassed.exitCode, 0, bypassed.logs.join('\n'))
  })
})
