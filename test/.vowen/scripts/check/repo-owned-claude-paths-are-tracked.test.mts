import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown> | undefined
}

interface ClaudePathsMockState {
  appliedPaths: Set<string> | undefined
  failMessages: string[]
  groupDepth: number
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
  spawnHandler?:
    | ((
        cmd: string,
        args: string[],
        options?: Record<string, unknown>,
      ) => Promise<{ stdout?: string | undefined }>)
    | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.repo-owned-claude-paths-are-tracked.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/repo-owned-claude-paths-are-tracked.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-claude-paths-init-'),
)
const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

const mockState: ClaudePathsMockState = {
  appliedPaths: undefined,
  failMessages: [],
  groupDepth: 0,
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:claude-paths-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-owned-claude-paths-are-tracked.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:claude-paths-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-owned-claude-paths-are-tracked.test.mocks')]
          export async function spawn(cmd, args, options) {
            state.spawnCalls.push({ cmd, args, options })
            if (state.spawnHandler) {
              return state.spawnHandler(cmd, args, options)
            }
            return { stdout: '' }
          }
        `,
      }
    }
    if (url === 'mock:claude-paths-applied') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-owned-claude-paths-are-tracked.test.mocks')]
          export function readAppliedPaths() {
            return state.appliedPaths
          }
        `,
      }
    }
    if (url === 'mock:claude-paths-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-owned-claude-paths-are-tracked.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:claude-paths-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:claude-paths-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.repo-owned-claude-paths-are-tracked.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-child-process' }
      }
      if (specifier === './payload-importers-are-preserved.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-applied' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:claude-paths-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ignoredAmong,
  isRepoOwnedClaudePath,
  REPO_OWNED_CLAUDE_DIRS,
  SEGREGATED_CLAUDE_DIRS,
} =
  await import('../../../../.vowen/scripts/check/repo-owned-claude-paths-are-tracked.mts')

afterEach(() => {
  mockState.appliedPaths = undefined
  mockState.failMessages.length = 0
  mockState.groupDepth = 0
  mockState.logMessages.length = 0
  mockState.repoRoot = initialRepo
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = undefined
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('repo-owned-claude-paths-are-tracked', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.help ?? '', /--quiet/)
  })

  it('classifies repo-owned paths across segregated, unsplit, and node_modules trees', () => {
    const config = {
      appliedPaths: new Set(['.claude/output-styles/vowen-style.md']),
      repoOwnedDirs: REPO_OWNED_CLAUDE_DIRS,
      segregatedDirs: SEGREGATED_CLAUDE_DIRS,
    }

    assert.equal(
      isRepoOwnedClaudePath('.claude\\hooks\\repo\\custom.mjs', config),
      true,
    )
    assert.equal(
      isRepoOwnedClaudePath('.claude/hooks/vowen/payload.mjs', config),
      false,
    )
    assert.equal(
      isRepoOwnedClaudePath('.claude/hooks/repo/node_modules/pkg/a.js', config),
      false,
    )
    assert.equal(
      isRepoOwnedClaudePath('.claude/output-styles/custom.md', config),
      true,
    )
    assert.equal(
      isRepoOwnedClaudePath('.claude/output-styles/vowen-style.md', config),
      false,
    )
    assert.equal(
      isRepoOwnedClaudePath('.claude/output-styles/custom.md', {
        repoOwnedDirs: REPO_OWNED_CLAUDE_DIRS,
        segregatedDirs: SEGREGATED_CLAUDE_DIRS,
      }),
      true,
    )
    assert.equal(isRepoOwnedClaudePath('.claude/settings.json', config), false)
  })

  it('batches git check-ignore calls, normalizes matched lines, and ignores non-zero exits', async () => {
    const paths = Array.from(
      { length: 501 },
      (_, index) => `.claude/hooks/repo/file-${index}.mts`,
    )
    mockState.spawnHandler = async (_cmd, args) => {
      if (args.includes('.claude/hooks/repo/file-0.mts')) {
        return {
          stdout: '.claude\\hooks\\repo\\file-0.mts\r\n\r\n',
        }
      }
      throw new Error('no ignored paths in batch')
    }

    const ignored = await ignoredAmong(paths)
    assert.deepEqual(ignored, ['.claude/hooks/repo/file-0.mts'])
    assert.equal(mockState.spawnCalls.length, 2)
    assert.equal(mockState.spawnCalls[0]?.args.length, 502)
    assert.equal(mockState.spawnCalls[1]?.args.length, 3)

    mockState.spawnCalls.length = 0
    mockState.spawnHandler = async () => ({ stdout: undefined })
    assert.deepEqual(await ignoredAmong(['.claude/hooks/repo/a.mts']), [])
  })

  it('fails open with exitCode 0 when git ls-files fails', async () => {
    mockState.spawnHandler = async () => {
      throw new Error('git unavailable')
    }

    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
    assert.deepEqual(mockState.failMessages, [])
  })

  it('reports clean status unless --quiet is set', async () => {
    mockState.appliedPaths = new Set(['.claude/output-styles/payload.md'])
    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === 'ls-files') {
        return {
          stdout: [
            '.claude/hooks/repo/custom.mjs',
            '.claude/hooks/vowen/payload.mjs',
            '.claude/output-styles/payload.md',
            '',
          ].join('\n'),
        }
      }
      throw new Error('no match')
    }

    process.argv = ['node', 'script.mts']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [
      'repo-owned-claude-paths-are-tracked: no repo-owned .claude path is ignored.',
    ])

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logMessages, [])
  })

  it('handles undefined ls-files stdout cleanly', async () => {
    mockState.spawnHandler = async () => ({ stdout: undefined })
    process.argv = ['node', 'script.mts', '--quiet']

    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.spawnCalls.length, 1)
  })

  it('fails with exitCode 1 and grouped diagnostics when repo-owned paths are ignored', async () => {
    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === 'ls-files') {
        return {
          stdout: [
            '.claude/hooks/repo/ignored.mjs',
            '.claude/output-styles/ignored-style.md',
          ].join('\n'),
        }
      }
      return {
        stdout: [
          '.claude/hooks/repo/ignored.mjs',
          '.claude/output-styles/ignored-style.md',
        ].join('\n'),
      }
    }

    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.equal(mockState.failMessages.length, 6)
    assert.match(
      mockState.failMessages[0]!,
      /2 repo-owned path\(s\) are gitignored/,
    )
    assert.equal(mockState.failMessages[1], '.claude/hooks/repo/ignored.mjs')
    assert.equal(
      mockState.failMessages[2],
      '.claude/output-styles/ignored-style.md',
    )
    assert.match(mockState.failMessages[5]!, /^Fix:/)
  })
})
