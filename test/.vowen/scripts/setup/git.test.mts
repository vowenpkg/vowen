import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/git.mts', import.meta.url),
)

interface SpawnCall {
  args: string[]
  command: string
  options: { cwd?: string }
}

const MOCK_KEY = Symbol.for('vowen.test.gitMocks')
const mockState: {
  calls: SpawnCall[]
  repoRoot: string
  statuses: number[]
} = {
  calls: [],
  repoRoot: '/tmp/mock-git-repo',
  statuses: [0, 0, 0],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:git-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitMocks')]
          export function spawnSync(command, args, options) {
            state.calls.push({ command, args, options })
            const status = state.statuses.shift() ?? 0
            return { status, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:git-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/git.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:git-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:git-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { applyGitPerformanceSettings, GIT_PERFORMANCE_SETTINGS } =
  await import('../../../../.vowen/scripts/setup/git.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

describe('git.mts', () => {
  it('applies each git config setting and unsets core.fsmonitor', () => {
    assert.deepEqual(GIT_PERFORMANCE_SETTINGS, [
      ['core.untrackedCache', 'true'],
      ['core.preloadIndex', 'true'],
    ])

    mockState.calls.length = 0
    mockState.statuses = [0, 0, 0]
    assert.equal(applyGitPerformanceSettings(), true)
    assert.equal(mockState.calls.length, 3)
    assert.deepEqual(mockState.calls[0]!.args, [
      'config',
      '--local',
      'core.untrackedCache',
      'true',
    ])
    assert.deepEqual(mockState.calls[1]!.args, [
      'config',
      '--local',
      'core.preloadIndex',
      'true',
    ])
    assert.deepEqual(mockState.calls[2]!.args, [
      'config',
      '--local',
      '--unset',
      'core.fsmonitor',
    ])
    assert.equal(mockState.calls[0]!.options.cwd, '/tmp/mock-git-repo')

    // Exit 5 from git config --unset means the key was not set (still succeeds).
    mockState.calls.length = 0
    mockState.statuses = [0, 0, 5]
    assert.equal(applyGitPerformanceSettings(), true)
    assert.equal(mockState.calls.length, 3)

    // Non-0 and non-5 from unset fails.
    mockState.calls.length = 0
    mockState.statuses = [0, 0, 2]
    assert.equal(applyGitPerformanceSettings(), false)
    assert.equal(mockState.calls.length, 3)

    // Fails early if setting a config key returns non-zero.
    mockState.calls.length = 0
    mockState.statuses = [1]
    assert.equal(applyGitPerformanceSettings(), false)
    assert.equal(mockState.calls.length, 1)

    mockState.calls.length = 0
    mockState.statuses = [0, 1]
    assert.equal(applyGitPerformanceSettings(), false)
    assert.equal(mockState.calls.length, 2)
  })

  it('executes CLI entrypoint for --describe, argument rejection, and --json run', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /Git index performance settings/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const cpMock = path.join(dir, 'mock-cp.mjs')
    const pathsMock = path.join(dir, 'mock-paths.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      cpMock,
      `export function spawnSync() {
  return { status: Number(process.env.MOCK_GIT_STATUS ?? '0'), stdout: '', stderr: '' }
}\n`,
    )
    writeFileSync(
      pathsMock,
      `export const REPO_ROOT = ${JSON.stringify(dir)}\n`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/setup/git.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    assert.deepEqual(JSON.parse(okRun.stdout.trim()), {
      ok: true,
      exitCode: 0,
    })

    const extraArgRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--unexpected'],
      { encoding: 'utf8' },
    )
    assert.equal(extraArgRun.status, 1)
    assert.match(extraArgRun.stderr, /setup:git takes no arguments/u)
  })
})
