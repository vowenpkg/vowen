import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { UnreleasedLineError } from '../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'

import type { GitRunner } from '../../../../.vowen/scripts/check/commits-have-no-ai-attribution/commit-history.mts'
import type { RegistryBoundaryOutcome } from '../../../../.vowen/scripts/check/commits-have-no-ai-attribution/registry-boundary.mts'
import type { AttributionScan } from '../../../../.vowen/scripts/check/commits-have-no-ai-attribution/scan.mts'

const REC_SEP = '\x1e'
const FIELD_SEP = '\x1f'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-no-ai-attr-'))
const tmpRepo = path.join(tmpRoot, 'repo')
mkdirSync(tmpRepo, { recursive: true })

function initGitRepo(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'tag.gpgSign', 'false'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync('git', ['config', 'core.hooksPath', '/dev/null'], {
    cwd: dir,
    stdio: 'ignore',
  })
  execFileSync(
    'git',
    ['commit', '--allow-empty', '-m', 'chore: initial clean commit'],
    { cwd: dir, stdio: 'ignore' },
  )
}

initGitRepo(tmpRepo)

const MOCK_KEY = Symbol.for('vowen.test.commitsNoAiAttributionMocks')
const mockState = {
  infoLogs: [] as string[],
  failLogs: [] as string[],
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
  verifyBoundaryOutcome: undefined as RegistryBoundaryOutcome | undefined,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:no-ai-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.commitsNoAiAttributionMocks')].repoRoot`,
      }
    }
    if (url === 'mock:no-ai-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:no-ai-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsNoAiAttributionMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:no-ai-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsNoAiAttributionMocks')]
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info(msg) { state.infoLogs.push(msg) },
              log(msg) { state.infoLogs.push(msg) },
              warn(msg) { state.failLogs.push(msg) },
              error(msg) { state.failLogs.push(msg) },
              fail(msg) { state.failLogs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:no-ai-registry-boundary') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsNoAiAttributionMocks')]
          export function isRegistryBoundarySkip(outcome) {
            return 'skipped' in outcome
          }
          export async function verifyBoundaryAgainstRegistry() {
            return state.verifyBoundaryOutcome
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/commits-have-no-ai-attribution.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:no-ai-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:no-ai-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:no-ai-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:no-ai-script-output' }
      }
      if (
        specifier === './commits-have-no-ai-attribution/registry-boundary.mts'
      ) {
        return { shortCircuit: true, url: 'mock:no-ai-registry-boundary' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, reportRegistryAgreement, runCheck } =
  await import('../../../../.vowen/scripts/check/commits-have-no-ai-attribution.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function makeCleanScan(boundary: AttributionScan['boundary']): AttributionScan {
  return {
    boundary,
    branches: [],
    branchesScanned: 1,
    commits: [],
    commitsScanned: 1,
    frozenCommits: [],
    localBranches: [],
    scope: 'HEAD (checked-out candidate)',
  }
}

function captureOutput() {
  mockState.infoLogs.length = 0
  mockState.failLogs.length = 0
  return {
    restore() {
      mockState.infoLogs.length = 0
      mockState.failLogs.length = 0
    },
    stderr: () => mockState.failLogs.join('\n'),
    stdout: () => mockState.infoLogs.join('\n'),
  }
}

describe('reportRegistryAgreement', () => {
  it('handles missing boundary, no registry target, skipped check, agreement, and disagreement', async () => {
    const io = captureOutput()
    try {
      assert.equal(
        await reportRegistryAgreement('/repo', makeCleanScan(undefined)),
        0,
      )
      assert.match(io.stdout(), /resolves no boundary/)

      const tagBoundary = {
        commit: 'deadbeef',
        kind: 'declared-tag',
        tag: 'v1.0.0',
      } as const

      mockState.verifyBoundaryOutcome = undefined
      assert.equal(
        await reportRegistryAgreement('/repo', makeCleanScan(tagBoundary)),
        0,
      )
      assert.match(io.stdout(), /publishes no npm package or crate/)

      mockState.verifyBoundaryOutcome = {
        reason: 'publish target is not npm or crates',
        skipped: true,
      }
      assert.equal(
        await reportRegistryAgreement('/repo', makeCleanScan(tagBoundary)),
        0,
      )
      assert.match(io.stdout(), /registry check skipped/)

      mockState.verifyBoundaryOutcome = {
        agrees: true,
        boundaryVersion: '1.0.0',
        detail: 'npm latest 1.0.0 matches v1.0.0',
        packageName: 'example-pkg',
        publishedLatest: '1.0.0',
        reachable: true,
        registry: 'npm',
      }
      assert.equal(
        await reportRegistryAgreement('/repo', makeCleanScan(tagBoundary)),
        0,
      )
      assert.match(io.stdout(), /npm latest 1\.0\.0 matches v1\.0\.0/)

      mockState.verifyBoundaryOutcome = {
        agrees: false,
        boundaryVersion: '1.0.0',
        detail: 'npm latest is 1.1.0 while boundary is v1.0.0',
        packageName: 'example-pkg',
        publishedLatest: '1.1.0',
        reachable: true,
        registry: 'npm',
      }
      assert.equal(
        await reportRegistryAgreement('/repo', makeCleanScan(tagBoundary)),
        1,
      )
      assert.match(io.stderr(), /disagrees with the registry/)
    } finally {
      mockState.verifyBoundaryOutcome = undefined
      io.restore()
    }
  })
})

describe('runCheck', () => {
  it('runs against a real temporary git repo with and without releaseLine config and verifyRegistry', async () => {
    const repoDir = mkdtempSync(path.join(tmpRoot, 'real-check-'))
    initGitRepo(repoDir)
    const io = captureOutput()
    try {
      assert.equal(await runCheck(repoDir), 0)
      assert.match(io.stdout(), /carries no tags/)
      assert.match(io.stdout(), /ok — 1 commit\(s\)/)

      execFileSync('git', ['tag', 'v1.0.0'], { cwd: repoDir, stdio: 'ignore' })
      mkdirSync(path.join(repoDir, '.config', 'repo'), { recursive: true })
      writeFileSync(
        path.join(repoDir, '.config', 'repo', 'vowen.json'),
        JSON.stringify({ release: { releaseLine: { boundaryTag: 'v1.0.0' } } }),
        'utf8',
      )
      mockState.verifyBoundaryOutcome = {
        agrees: true,
        boundaryVersion: '1.0.0',
        detail: 'matches v1.0.0',
        packageName: 'pkg',
        publishedLatest: '1.0.0',
        reachable: true,
        registry: 'npm',
      }
      assert.equal(await runCheck(repoDir, { verifyRegistry: true }), 0)
      assert.match(io.stdout(), /--verify-registry: matches v1\.0\.0/)
    } finally {
      mockState.verifyBoundaryOutcome = undefined
      io.restore()
    }
  })

  it('reports commit findings, branch findings, UnreleasedLineError, AttributionScanError, and unknown errors', async () => {
    const io = captureOutput()
    try {
      const commitFindingGit: GitRunner = async args => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return { ok: true, stdout: 'true\n' }
        }
        if (args[0] === 'rev-parse' && args[1] === '--verify') {
          return { ok: true, stdout: '111111111111\n' }
        }
        if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
          return { ok: true, stdout: 'false\n' }
        }
        if (args[0] === 'describe') {
          return { ok: false, stdout: '' }
        }
        if (args[0] === 'for-each-ref') {
          return { ok: true, stdout: '' }
        }
        if (args[0] === 'log') {
          return {
            ok: true,
            stdout: `111111111111${FIELD_SEP}feat: bad${FIELD_SEP}feat: bad\n\nCo-Authored-By: Claude <noreply@anthropic.com>${REC_SEP}`,
          }
        }
        if (args[0] === 'symbolic-ref') {
          return { ok: true, stdout: 'refs/heads/main\n' }
        }
        return { ok: false, stdout: '' }
      }
      assert.equal(await runCheck('/repo', { git: commitFindingGit }), 1)
      assert.match(io.stderr(), /AI-attribution fingerprint\(s\) found/)

      const branchFindingGit: GitRunner = async args => {
        if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
          return { ok: true, stdout: 'true\n' }
        }
        if (args[0] === 'rev-parse' && args[1] === '--verify') {
          return { ok: true, stdout: '111111111111\n' }
        }
        if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
          return { ok: true, stdout: 'false\n' }
        }
        if (args[0] === 'describe') {
          return { ok: false, stdout: '' }
        }
        if (args[0] === 'for-each-ref') {
          return { ok: true, stdout: '' }
        }
        if (args[0] === 'log') {
          return {
            ok: true,
            stdout: `111111111111${FIELD_SEP}feat: ok${FIELD_SEP}feat: ok${REC_SEP}`,
          }
        }
        if (args[0] === 'symbolic-ref') {
          return { ok: true, stdout: 'refs/heads/codex/topic\n' }
        }
        return { ok: false, stdout: '' }
      }
      assert.equal(await runCheck('/repo', { git: branchFindingGit }), 1)
      assert.match(io.stderr(), /codex\/topic/)

      const unreleasedGit: GitRunner = async () => {
        throw new UnreleasedLineError({
          findingCount: 1,
          ref: 'HEAD',
          tagCount: 2,
        })
      }
      assert.equal(await runCheck('/repo', { git: unreleasedGit }), 1)
      assert.match(io.stderr(), /not on a released line/)

      const scanFailGit: GitRunner = async () => ({
        error: 'not a git repository',
        ok: false,
        stdout: '',
      })
      assert.equal(await runCheck('/repo', { git: scanFailGit }), 1)
      assert.match(io.stderr(), /cannot verify the AI-attribution rule/)

      const unexpectedErrGit: GitRunner = async () => {
        throw new TypeError('unexpected failure')
      }
      assert.equal(await runCheck('/repo', { git: unexpectedErrGit }), 1)
      assert.match(io.stderr(), /TypeError: unexpected failure/)
    } finally {
      io.restore()
    }
  })
})

describe('main and entrypoint wiring', () => {
  it('registers SCRIPT_META with runMain and parses CLI flags and GitHub env', async () => {
    const originalArgv = process.argv
    const prevEnv = {
      GITHUB_ACTIONS: process.env['GITHUB_ACTIONS'],
      GITHUB_EVENT_NAME: process.env['GITHUB_EVENT_NAME'],
      GITHUB_HEAD_REF: process.env['GITHUB_HEAD_REF'],
      GITHUB_REF: process.env['GITHUB_REF'],
    }
    const io = captureOutput()

    try {
      assert.equal(mockState.runMainCalls.length, 1)
      assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
      assert.match(
        mockState.runMainCalls[0]?.meta.help ?? '',
        /--verify-registry/,
      )

      process.argv = ['node', 'commits-have-no-ai-attribution.mts']
      assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
      assert.match(io.stdout(), /ok — 1 commit\(s\)/)

      process.env['GITHUB_ACTIONS'] = 'true'
      process.env['GITHUB_EVENT_NAME'] = 'pull_request'
      process.env['GITHUB_HEAD_REF'] = 'feat/pr-topic'
      process.env['GITHUB_REF'] = 'refs/pull/1/merge'
      process.argv = [
        'node',
        'commits-have-no-ai-attribution.mts',
        '--all',
        '--verify-registry',
      ]
      assert.equal(await main(), 0)

      process.argv = [
        'node',
        'commits-have-no-ai-attribution.mts',
        '--unpushed',
      ]
      assert.equal(await main(), 0)
    } finally {
      process.argv = originalArgv
      for (const [key, value] of Object.entries(prevEnv)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      io.restore()
    }
  })
})
