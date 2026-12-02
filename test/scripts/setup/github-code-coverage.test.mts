import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  browserSessionName,
  codeQualitySettingsUrl,
  enableCodeQualityWithBrowser,
  generateActionsLock,
  main,
  parseGitHubRemote,
  repositoryFromOrigin,
  setupGithubCodeCoverage,
} from '../../../scripts/setup/github-code-coverage.mts'

test('parseGitHubRemote accepts HTTPS, SSH URL and SCP remotes', () => {
  for (const remote of [
    'https://github.com/owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
  ]) {
    assert.equal(parseGitHubRemote(remote), 'owner/repo')
  }
  assert.equal(parseGitHubRemote('https://example.com/owner/repo'), undefined)
})

test('settings URL validates the repository identifier', () => {
  assert.equal(
    codeQualitySettingsUrl('owner/repo'),
    'https://github.com/owner/repo/settings/code-security/quality',
  )
  assert.throws(() => codeQualitySettingsUrl('../repo'), /Invalid GitHub/u)
})

test('browserSessionName creates a repository-specific session', () => {
  assert.equal(
    browserSessionName('Owner/Repo'),
    'vowen-code-coverage-owner-repo',
  )
})

test('repositoryFromOrigin reads and validates origin', () => {
  assert.equal(
    repositoryFromOrigin('/repo', (_file, args) => {
      assert.deepEqual(args, ['remote', 'get-url', 'origin'])
      return 'git@github.com:owner/repo.git'
    }),
    'owner/repo',
  )
  assert.throws(
    () => repositoryFromOrigin('/repo', () => 'https://example.com/x/y'),
    /origin remote/u,
  )
})

test('generateActionsLock targets the adopter workflow and reports failures', async () => {
  let repository = ''
  let workflows: readonly string[] = []
  await generateActionsLock('/consumer', async (root, paths) => {
    repository = root
    workflows = paths
    return { data: undefined, exitCode: 0 }
  })
  assert.equal(repository, '/consumer')
  assert.deepEqual(workflows, ['.github/workflows/vowen-code-coverage.yml'])
  await assert.rejects(
    generateActionsLock('/consumer', async () => ({
      data: undefined,
      exitCode: 1,
    })),
    /Could not update/u,
  )
})

test('enableCodeQualityWithBrowser enables and verifies the repository setting', () => {
  const calls: string[][] = []
  let enabled = false
  const result = enableCodeQualityWithBrowser('owner/repo', {
    root: '/repo',
    binary: '/bin/agent-browser',
    run: (_file, args) => {
      const command = args.slice(2)
      calls.push(command)
      if (command[0] === 'get' && command[1] === 'url') {
        return 'https://github.com/owner/repo/settings/code-security/quality'
      }
      if (command[0] === 'get' && command[1] === 'text') {
        return enabled ? 'Code Quality analysis On' : 'Enable code quality'
      }
      if (command[0] === 'click' && command[1] === 'text=Save changes') {
        enabled = true
      }
      return ''
    },
  })
  assert.equal(result, 'enabled')
  assert.ok(
    calls.some(
      args => args[0] === 'click' && args[1] === 'text=Enable code quality',
    ),
  )
  assert.ok(
    calls.some(args => args[0] === 'click' && args[1] === 'text=Save changes'),
  )
})

test('enableCodeQualityWithBrowser reports enabled and sign-in states', () => {
  const alreadyEnabled = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: (_file, args) =>
      args.at(-1) === 'url'
        ? 'https://github.com/owner/repo/settings/code-security/quality'
        : 'Code Quality analysis On',
  })
  assert.equal(alreadyEnabled, 'already-enabled')

  const manual = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: (_file, args) =>
      args.at(-1) === 'url' ? 'https://github.com/login' : 'Sign in',
  })
  assert.equal(manual, 'manual')
})

test('setupGithubCodeCoverage can install only the workflow lock', async () => {
  let called = false
  const state = await setupGithubCodeCoverage('/consumer', {
    generateLock: async () => {
      called = true
      return { data: undefined, exitCode: 0 }
    },
  })
  assert.equal(state, 'workflow-only')
  assert.equal(called, true)
})

test('setupGithubCodeCoverage optionally enables the GitHub setting', async () => {
  const calls: string[][] = []
  const state = await setupGithubCodeCoverage('/consumer', {
    enable: true,
    generateLock: async () => ({ data: undefined, exitCode: 0 }),
    run: (_file, args) => {
      calls.push([...args])
      if (args[0] === 'remote') return 'https://github.com/owner/repo.git'
      if (args.at(-1) === 'url') return 'https://github.com/login'
      return 'Sign in'
    },
  })
  assert.equal(state, 'manual')
  assert.ok(calls.some(args => args[0] === 'remote'))
})

test('main supports help', async () => {
  assert.equal(await main(['--help']), 0)
})

test('repositoryFromOrigin uses defaultRunner on a real git repository', t => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-cov-repo-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['init'], { cwd: repo }).status, 0)
  assert.equal(
    spawnSync(
      'git',
      ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'],
      { cwd: repo },
    ).status,
    0,
  )
  assert.equal(repositoryFromOrigin(repo), 'owner/repo')
})

test('enableCodeQualityWithBrowser handles Disable text, missing permissions, failed save, and thrown errors', () => {
  const disabledButton = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: (_file, args) =>
      args.at(-1) === 'url'
        ? 'https://github.com/owner/repo/settings/code-security/quality'
        : 'Disable code quality',
  })
  assert.equal(disabledButton, 'already-enabled')

  const ineligible = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: (_file, args) =>
      args.at(-1) === 'url'
        ? 'https://github.com/owner/repo/settings/code-security/quality'
        : 'Upgrade plan or ask admin',
  })
  assert.equal(ineligible, 'manual')

  const saveDidNotStick = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: (_file, args) => {
      const command = args.slice(2)
      if (command[0] === 'get' && command[1] === 'url') {
        return 'https://github.com/owner/repo/settings/code-security/quality'
      }
      if (command[0] === 'get' && command[1] === 'text') {
        return 'Enable code quality'
      }
      return ''
    },
  })
  assert.equal(saveDidNotStick, 'manual')

  const nonErrorThrow = enableCodeQualityWithBrowser('owner/repo', {
    binary: 'agent-browser',
    run: () => {
      throw 'browser crashed'
    },
  })
  assert.equal(nonErrorThrow, 'manual')
})

test('github-code-coverage CLI runs help, workflow-only, and --enable modes', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gh-cov-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))
  assert.equal(spawnSync('git', ['init'], { cwd: tmpdir }).status, 0)
  assert.equal(
    spawnSync(
      'git',
      ['remote', 'add', 'origin', 'https://github.com/owner/repo.git'],
      { cwd: tmpdir },
    ).status,
    0,
  )

  const script = fileURLToPath(
    new URL('../../../scripts/setup/github-code-coverage.mts', import.meta.url),
  )
  const helpResult = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node scripts\/setup\/github-code-coverage\.mts/u,
  )

  const lockMock = path.join(tmpdir, 'actions-lock-mock.mjs')
  const pathsMock = path.join(tmpdir, 'paths-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')
  writeFileSync(
    lockMock,
    `export async function generateActionsLockForRepository() {
  return { data: undefined, exitCode: 0 }
}\n`,
  )
  writeFileSync(
    pathsMock,
    `export function nodeModulesBinPath() {
  return ${JSON.stringify(path.join(tmpdir, 'nonexistent-agent-browser'))}
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/setup/github-code-coverage.mts')) {
      if (specifier.endsWith('/actions-lock/actions-lock.mts')) {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(lockMock).href)} }
      }
      if (specifier.endsWith('/paths.mts')) {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const workflowOnly = spawnSync(
    process.execPath,
    ['--import', preload, script, '--root', tmpdir],
    { encoding: 'utf8' },
  )
  assert.equal(workflowOnly.status, 0, workflowOnly.stderr)
  assert.match(
    workflowOnly.stdout,
    /Updated the GitHub Actions lock for the coverage workflow\./u,
  )

  const enableMode = spawnSync(
    process.execPath,
    ['--import', preload, script, '--root', tmpdir, '--enable'],
    { encoding: 'utf8' },
  )
  assert.equal(enableMode.status, 0, enableMode.stderr)
  assert.match(
    enableMode.stdout,
    /Finish enabling GitHub Code Quality in the browser/u,
  )
})
