import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GhDefaultRepoGap } from '../../../../../.vowen/scripts/check/gh-default-repo-matches-origin.mts'

interface SyncReturn {
  status: number | null
  stderr: string | Buffer | null
  stdout: string | Buffer | null
}

interface GitProbesMockState {
  applyGhFixCalls: string[]
  applyGhFixResult: boolean
  ghGapResult: GhDefaultRepoGap | undefined
  gitSyncCalls: Array<{
    args: readonly string[]
    options: Record<string, unknown>
  }>
  gitSyncImpl?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => SyncReturn)
    | undefined
  spawnSyncCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnSyncImpl?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => SyncReturn)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.git-probes.test.mocks')
const mockState: GitProbesMockState = {
  applyGhFixCalls: [],
  applyGhFixResult: true,
  ghGapResult: undefined,
  gitSyncCalls: [],
  spawnSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'doctor/git/probes.mts'),
).href
const MOCK_QUERY = '?git-probes-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.git-probes.test.mocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnSyncCalls.push({ command, args, options })
  if (state.spawnSyncImpl) {
    return state.spawnSyncImpl(command, args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  ],
  [
    `${scriptUrl('git/exec.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.git-probes.test.mocks')]
export function gitSync(args, options = {}) {
  state.gitSyncCalls.push({ args, options })
  if (state.gitSyncImpl) {
    return state.gitSyncImpl(args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  ],
  [
    `${scriptUrl('check/gh-default-repo-matches-origin.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.git-probes.test.mocks')]
export function detectGhDefaultRepoGap() {
  return state.ghGapResult
}
export function applyGhDefaultRepoFix(cwd) {
  state.applyGhFixCalls.push(cwd)
  return state.applyGhFixResult
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockedUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPER_SOURCES.has(mockedUrl)) {
        return { ...resolved, url: mockedUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { isSquashHistoryRepo, resolveDefaultBranch, runGitHygieneProbes } =
  await import('../../../../../.vowen/scripts/doctor/git/probes.mts')

function resetMocks(): void {
  mockState.applyGhFixCalls = []
  mockState.applyGhFixResult = true
  mockState.ghGapResult = undefined
  mockState.gitSyncCalls = []
  mockState.gitSyncImpl = undefined
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-probes-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeRoster(cwd: string, content: string): void {
  const rosterPath = path.join(
    cwd,
    '.claude/skills/vowen/_shared/vowen-repos.json',
  )
  mkdirSync(path.dirname(rosterPath), { recursive: true })
  writeFileSync(rosterPath, content, 'utf8')
}

test('isSquashHistoryRepo handles missing roster, remote resolution, fallback basename, and invalid JSON', t => {
  resetMocks()
  const cwd = makeTempDir(t)
  assert.equal(isSquashHistoryRepo(cwd), false)

  writeRoster(
    cwd,
    JSON.stringify({
      repos: [
        { name: 'remote-repo', optIns: ['squash-history'] },
        { name: path.basename(cwd), optIns: ['other-opt-in'] },
      ],
    }),
  )

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'git@github.com:org/remote-repo.git\n',
  })
  assert.equal(isSquashHistoryRepo(cwd), true)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '/\n',
  })
  assert.equal(isSquashHistoryRepo(cwd), false)

  mockState.gitSyncImpl = () => ({
    status: 1,
    stderr: 'no remote',
    stdout: '',
  })
  assert.equal(isSquashHistoryRepo(cwd), false)

  writeRoster(
    cwd,
    JSON.stringify({
      repos: [{ name: path.basename(cwd), optIns: ['squash-history'] }],
    }),
  )
  assert.equal(isSquashHistoryRepo(cwd), true)

  writeRoster(cwd, JSON.stringify({}))
  assert.equal(isSquashHistoryRepo(cwd), false)

  writeRoster(cwd, '{ invalid json')
  assert.equal(isSquashHistoryRepo(cwd), false)
})

test('resolveDefaultBranch parses origin/HEAD with or without slash and falls back to main', t => {
  resetMocks()
  const cwd = makeTempDir(t)

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'origin/develop\n',
  })
  assert.equal(resolveDefaultBranch(cwd), 'develop')

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'trunk\n',
  })
  assert.equal(resolveDefaultBranch(cwd), 'trunk')

  mockState.spawnSyncImpl = () => ({
    status: 1,
    stderr: 'not a symbolic ref',
    stdout: '',
  })
  assert.equal(resolveDefaultBranch(cwd), 'main')
})

test('runGitHygieneProbes returns empty immediately when .git is absent', t => {
  resetMocks()
  const cwd = makeTempDir(t)

  const findings = runGitHygieneProbes({ cwd, doFix: false })
  assert.deepEqual(findings, [])
  assert.equal(mockState.spawnSyncCalls.length, 0)
  assert.equal(mockState.gitSyncCalls.length, 0)
})

test('runGitHygieneProbes collects all findings in report mode using inline stranded detection', t => {
  resetMocks()
  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.git'))

  mockState.ghGapResult = {
    effective: 'upstream/repo',
    fix: 'gh repo set-default org/repo',
    origin: 'org/repo',
    reason: 'marker points to upstream',
  }

  mockState.gitSyncImpl = args => {
    if (args[0] === 'worktree') {
      return {
        status: 0,
        stderr: '',
        stdout: [
          `worktree ${cwd}`,
          'HEAD 111111111111',
          'branch refs/heads/main',
          '',
          `worktree ${path.join(cwd, '.worktrees/sync-1')}`,
          'HEAD 222222222222',
          'branch refs/heads/chore/vowen-deadbeef',
          '',
          'worktree ',
          'branch refs/heads/chore/vowen-empty',
        ].join('\n'),
      }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  mockState.spawnSyncImpl = (_cmd, args = []) => {
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stderr: '', stdout: 'origin/main\n' }
    }
    if (args[0] === 'log' && args[1] === '--format=%H\t%G?') {
      return {
        status: 0,
        stderr: '',
        stdout: 'abcdef1234567890\tN\n',
      }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stderr: '', stdout: '3\t1\n' }
    }
    if (args[0] === 'log' && args[1] === '--format=%H\t%s') {
      return {
        status: 0,
        stderr: '',
        stdout: '\n1234567890ab\tchore(vowen): sync template@deadbeef\n\n',
      }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  const findings = runGitHygieneProbes({ cwd, doFix: false })
  assert.equal(findings.length, 5)
  assert.match(findings[0]!.what, /Unsigned commits/)
  assert.match(findings[1]!.what, /Diverged default branch/)
  assert.equal(findings[2]!.what, 'gh default repo does not match origin')
  assert.equal(findings[2]!.fixable, true)
  assert.equal(findings[2]!.where, `${cwd}/.git/config`)
  assert.match(findings[3]!.what, /Removable sync worktrees/)
  assert.match(findings[4]!.what, /Stranded sync/)
  assert.equal(mockState.applyGhFixCalls.length, 0)
})

test('runGitHygieneProbes handles doFix mode, squash-history suppression, failed git commands, and non-sync bail', t => {
  resetMocks()
  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.git'))
  writeRoster(
    cwd,
    JSON.stringify({
      repos: [{ name: path.basename(cwd), optIns: ['squash-history'] }],
    }),
  )

  mockState.ghGapResult = {
    effective: 'upstream/repo',
    fix: 'gh repo set-default org/repo',
    origin: 'org/repo',
    reason: 'marker points to upstream',
  }
  mockState.applyGhFixResult = true

  mockState.gitSyncImpl = args => {
    if (args[0] === 'worktree') {
      return { status: 1, stderr: 'wt err', stdout: null }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  mockState.spawnSyncImpl = (_cmd, args = []) => {
    if (args[0] === 'symbolic-ref') {
      return { status: 1, stderr: '', stdout: '' }
    }
    if (args[0] === 'log' && args[1] === '--format=%H\t%G?') {
      return { status: 1, stderr: 'bad ref', stdout: null }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stderr: '', stdout: '2\t1\n' }
    }
    if (args[0] === 'log' && args[1] === '--format=%H\t%s') {
      return { status: 1, stderr: '', stdout: null }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  const fixedFindings = runGitHygieneProbes({ cwd, doFix: true })
  assert.deepEqual(fixedFindings, [])
  assert.deepEqual(mockState.applyGhFixCalls, [cwd])

  // Now cover failed applyGhDefaultRepoFix, NaN rev-list, single-token rev-list, and non-sync commit bail.
  resetMocks()
  mockState.ghGapResult = {
    effective: 'upstream/repo',
    fix: 'gh repo set-default org/repo',
    origin: 'org/repo',
    reason: 'marker points to upstream',
  }
  mockState.applyGhFixResult = false
  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })
  mockState.spawnSyncImpl = (_cmd, args = []) => {
    if (args[0] === 'rev-list') {
      return { status: 0, stderr: '', stdout: 'not-a-number invalid\n' }
    }
    if (args[0] === 'log' && args[1] === '--format=%H\t%s') {
      return {
        status: 0,
        stderr: '',
        stdout: '1234567890ab\tfeat: real user work\n',
      }
    }
    return { status: 0, stderr: '', stdout: '' }
  }

  const unfixedFindings = runGitHygieneProbes({ cwd, doFix: true })
  assert.equal(unfixedFindings.length, 1)
  assert.equal(
    unfixedFindings[0]!.what,
    'gh default repo does not match origin',
  )

  // Cover failed rev-list and single-number rev-list output.
  resetMocks()
  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })
  mockState.spawnSyncImpl = (_cmd, args = []) => {
    if (args[0] === 'rev-list') {
      return { status: 1, stderr: 'err', stdout: null }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.deepEqual(runGitHygieneProbes({ cwd, doFix: false }), [])

  mockState.spawnSyncImpl = (_cmd, args = []) => {
    if (args[0] === 'rev-list') {
      return { status: 0, stderr: '', stdout: '0' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.deepEqual(runGitHygieneProbes({ cwd, doFix: false }), [])
})

test('runGitHygieneProbes shells to cleanup-stranded.mts when present in vowen checkout', t => {
  resetMocks()
  const cwd = makeTempDir(t)
  mkdirSync(path.join(cwd, '.git'))
  const cleanupScript = path.join(cwd, 'scripts/repo/cleanup-stranded.mts')
  mkdirSync(path.dirname(cleanupScript), { recursive: true })
  writeFileSync(cleanupScript, '// placeholder\n', 'utf8')

  mockState.gitSyncImpl = () => ({ status: 0, stderr: '', stdout: '' })

  // Empty/non-string stdout+stderr returns no finding.
  mockState.spawnSyncImpl = cmd => {
    if (cmd === process.execPath) {
      return { status: 0, stderr: null, stdout: null }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.deepEqual(runGitHygieneProbes({ cwd, doFix: false }), [])

  // Non-empty dry-run output is parsed via detectStrandedSync.
  mockState.spawnSyncImpl = (cmd, args = []) => {
    if (cmd === process.execPath) {
      assert.deepEqual(args, [
        'scripts/repo/cleanup-stranded.mts',
        '--target',
        '.',
        '--dry-run',
      ])
      return {
        status: 0,
        stderr: '',
        stdout: [
          '[vowen] stranded local commits (1):',
          '  abc123456789  chore(vowen): sync template@deadbeef',
          '[vowen] --dry-run: nothing applied.',
        ].join('\n'),
      }
    }
    return { status: 0, stderr: '', stdout: '' }
  }

  const findings = runGitHygieneProbes({ cwd, doFix: false })
  assert.equal(findings.length, 1)
  assert.match(findings[0]!.what, /Stranded sync/)
})
