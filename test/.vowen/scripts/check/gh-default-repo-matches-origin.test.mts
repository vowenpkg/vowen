import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitSyncResultLike {
  status: number | null
  stdout: Buffer | string | null
}

interface MockState {
  debugs: Array<{ message: string; ns: string }>
  fails: string[]
  gitSyncImpl: (
    args: readonly string[],
    options: { cwd?: string; timeout?: number },
  ) => GitSyncResultLike
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  spawnSyncCalls: Array<{
    args: readonly string[]
    cmd: string
    options: unknown
  }>
}

const tmpRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-gh-default-repo-'),
)

const MOCK_KEY = Symbol.for('vowen.test.ghDefaultRepo')
const mockState: MockState = {
  debugs: [],
  fails: [],
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  repoRoot: tmpRepoRoot,
  runMainCalls: [],
  spawnSyncCalls: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/gh-default-repo-matches-origin.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-git-exec' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gh-default-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gh-default-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.ghDefaultRepo')].repoRoot`,
      }
    }
    if (url === 'mock:gh-default-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDefaultRepo')]
          export function gitSync(args, options) {
            return state.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === 'mock:gh-default-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDefaultRepo')]
          export function spawnSync(cmd, args, options) {
            state.spawnSyncCalls.push({ cmd, args, options })
            return { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:gh-default-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDefaultRepo')]
          export function getScriptLogger() {
            return {
              info: () => {},
              log: () => {},
              warn: () => {},
              error: () => {},
              fail: message => state.fails.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-default-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDefaultRepo')]
          export function debugNs(ns, message) {
            state.debugs.push({ ns, message })
          }
        `,
      }
    }
    if (url === 'mock:gh-default-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gh-default-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDefaultRepo')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  applyGhDefaultRepoFix,
  detectGhDefaultRepoGap,
  evaluateGhDefaultRepo,
  main,
  parseGhResolved,
  parseGitHubRepo,
  parseRemotes,
  runCheck,
} =
  await import('../../../../.vowen/scripts/check/gh-default-repo-matches-origin.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRepoRoot, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.debugs = []
  mockState.fails = []
  mockState.spawnSyncCalls = []
  mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
})

describe('gh-default-repo-matches-origin', () => {
  it('parseGitHubRepo parses https, ssh, and scp-like GitHub URLs and rejects others', () => {
    assert.equal(
      parseGitHubRepo('https://github.com/octocat/hello-world.git'),
      'octocat/hello-world',
    )
    assert.equal(
      parseGitHubRepo('  http://token@github.com/octocat/hello-world/  '),
      'octocat/hello-world',
    )
    assert.equal(
      parseGitHubRepo('ssh://git@github.com/octocat/hello-world.git'),
      'octocat/hello-world',
    )
    assert.equal(
      parseGitHubRepo('git@github.com:octocat/hello-world.git'),
      'octocat/hello-world',
    )
    assert.equal(
      parseGitHubRepo('git@github.com:octocat/hello-world'),
      'octocat/hello-world',
    )
    assert.equal(
      parseGitHubRepo('https://gitlab.com/octocat/hello-world.git'),
      undefined,
    )
    assert.equal(parseGitHubRepo('not-a-url'), undefined)
  })

  it('parseRemotes collects GitHub fetch remotes and ignores push, malformed, or non-GitHub lines', () => {
    const output = [
      '',
      'origin\thttps://github.com/acme/widget.git (fetch)',
      'origin\thttps://github.com/acme/widget.git (push)',
      'upstream\tgit@github.com:upstream-org/widget.git (fetch)',
      'malformed (fetch)',
      'mirror\thttps://gitlab.com/acme/widget.git (fetch)',
    ].join('\n')

    const remotes = parseRemotes(output)
    assert.deepEqual(
      [...remotes.entries()],
      [
        ['origin', 'acme/widget'],
        ['upstream', 'upstream-org/widget'],
      ],
    )
  })

  it('parseGhResolved parses explicit values, bare keys, and ignores unrelated lines', () => {
    const output = [
      'unrelated.key value',
      'remote.origin.gh-resolved base',
      'remote.upstream.gh-resolved upstream-org/widget',
      'remote.bare.gh-resolved',
    ].join('\n')

    const resolved = parseGhResolved(output)
    assert.deepEqual(
      [...resolved.entries()],
      [
        ['origin', 'base'],
        ['upstream', 'upstream-org/widget'],
        ['bare', 'base'],
      ],
    )
  })

  it('evaluateGhDefaultRepo returns undefined for healthy configurations', () => {
    // No GitHub origin -> fail-open
    assert.equal(
      evaluateGhDefaultRepo(new Map([['upstream', 'org/repo']]), new Map()),
      undefined,
    )

    // Single distinct repo (two remotes pointing to same repo case-insensitively), no marker
    assert.equal(
      evaluateGhDefaultRepo(
        new Map([
          ['origin', 'Acme/Widget'],
          ['mirror', 'acme/widget'],
        ]),
        new Map(),
      ),
      undefined,
    )

    // Marker resolves to origin via `base` and via explicit owner/repo (case-insensitive)
    assert.equal(
      evaluateGhDefaultRepo(
        new Map([
          ['origin', 'Acme/Widget'],
          ['upstream', 'Parent/Widget'],
        ]),
        new Map([
          ['origin', 'base'],
          ['upstream', 'acme/widget'],
        ]),
      ),
      undefined,
    )
  })

  it('evaluateGhDefaultRepo detects mismatched markers, unknown-remote base markers, and ambiguous remotes', () => {
    const mismatch = evaluateGhDefaultRepo(
      new Map([
        ['origin', 'acme/widget'],
        ['upstream', 'parent/widget'],
      ]),
      new Map([['upstream', 'base']]),
    )
    assert.equal(mismatch?.effective, 'parent/widget')
    assert.equal(mismatch?.origin, 'acme/widget')
    assert.equal(mismatch?.fix, 'gh repo set-default acme/widget')
    assert.match(mismatch!.reason, /remote\.upstream\.gh-resolved = base/)

    const unknownRemote = evaluateGhDefaultRepo(
      new Map([['origin', 'acme/widget']]),
      new Map([['ghost', 'base']]),
    )
    assert.equal(unknownRemote?.effective, undefined)
    assert.match(unknownRemote!.reason, /resolves to an unknown repo/)

    const ambiguous = evaluateGhDefaultRepo(
      new Map([
        ['origin', 'acme/widget'],
        ['upstream', 'parent/widget'],
      ]),
      new Map(),
    )
    assert.equal(ambiguous?.effective, undefined)
    assert.match(ambiguous!.reason, /2 distinct GitHub repos/)
  })

  it('detectGhDefaultRepoGap fails open when git stdout is not a string and handles missing config', () => {
    mockState.gitSyncImpl = () => ({ status: 1, stdout: null })
    assert.equal(detectGhDefaultRepoGap('/custom/cwd'), undefined)

    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      return { status: 1, stdout: null }
    }
    const gap = detectGhDefaultRepoGap('/custom/cwd')
    assert.equal(gap?.origin, 'acme/widget')
  })

  it('applyGhDefaultRepoFix unsets stray markers, sets origin base, and verifies post-state', () => {
    let fixed = false
    mockState.gitSyncImpl = args => {
      if (args[0] === 'config' && args[1] === '--get-regexp') {
        return {
          status: 0,
          stdout: fixed
            ? 'remote.origin.gh-resolved base\n'
            : 'remote.origin.gh-resolved acme/widget\nremote.upstream.gh-resolved base\n',
        }
      }
      if (args[0] === 'config' && args[1] === 'remote.origin.gh-resolved') {
        fixed = true
        return { status: 0, stdout: '' }
      }
      return {
        status: 0,
        stdout: [
          'origin\thttps://github.com/acme/widget.git (fetch)',
          'upstream\thttps://github.com/parent/widget.git (fetch)',
        ].join('\n'),
      }
    }

    assert.equal(applyGhDefaultRepoFix('/repo/dir'), true)
    assert.equal(mockState.spawnSyncCalls.length, 1)
    assert.deepEqual(mockState.spawnSyncCalls[0]?.args, [
      'config',
      '--unset-all',
      'remote.upstream.gh-resolved',
    ])

    // Also cover configOut === undefined branch in applyGhDefaultRepoFix and false return
    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      return { status: 1, stdout: null }
    }
    assert.equal(applyGhDefaultRepoFix('/repo/dir'), false)
  })

  it('runCheck handles healthy, fixed, unfixed, and unfixable states', () => {
    // Healthy
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: 'origin\thttps://github.com/acme/widget.git (fetch)\n',
    })
    assert.equal(runCheck(), 0)
    assert.equal(mockState.debugs.length, 1)
    assert.match(mockState.debugs[0]!.message, /resolves to origin/)

    // Gap without --fix
    mockState.debugs = []
    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      return { status: 1, stdout: '' }
    }
    assert.equal(runCheck(), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /gh default repo does not match origin/)

    // Gap with --fix succeeding
    mockState.fails = []
    let isFixed = false
    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      if (args[0] === 'config' && args[1] === '--get-regexp') {
        return {
          status: 0,
          stdout: isFixed ? 'remote.origin.gh-resolved base\n' : '',
        }
      }
      if (args[0] === 'config' && args[1] === 'remote.origin.gh-resolved') {
        isFixed = true
        return { status: 0, stdout: '' }
      }
      return { status: 0, stdout: '' }
    }
    assert.equal(runCheck({ fix: true }), 0)
    assert.equal(mockState.debugs.length, 1)
    assert.match(mockState.debugs[0]!.message, /fixed: gh default repo set/)

    // Gap with --fix failing post-check
    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      return { status: 1, stdout: '' }
    }
    assert.equal(runCheck({ fix: true }), 1)
    assert.equal(mockState.fails.length, 1)
  })

  it('main sets process.exitCode based on runCheck and --fix flag', async t => {
    const prevArgv = [...process.argv]
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    let isFixed = false
    mockState.gitSyncImpl = args => {
      if (args[0] === 'remote') {
        return {
          status: 0,
          stdout: [
            'origin\thttps://github.com/acme/widget.git (fetch)',
            'upstream\thttps://github.com/parent/widget.git (fetch)',
          ].join('\n'),
        }
      }
      if (args[0] === 'config' && args[1] === '--get-regexp') {
        return {
          status: 0,
          stdout: isFixed ? 'remote.origin.gh-resolved base\n' : '',
        }
      }
      if (args[0] === 'config' && args[1] === 'remote.origin.gh-resolved') {
        isFixed = true
        return { status: 0, stdout: '' }
      }
      return { status: 0, stdout: '' }
    }

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)

    process.argv = ['node', 'script.mts', '--fix']
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 0)

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })
})
