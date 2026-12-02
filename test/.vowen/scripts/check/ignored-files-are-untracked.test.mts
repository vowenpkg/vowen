import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  UntrackAction,
  UntrackExecFailure,
} from '../../../../.vowen/scripts/checks/untrack-offenders.mts'

const REPO_ROOT_DEFAULT = fileURLToPath(new URL('../../../..', import.meta.url))
const TARGET_PATH = path.join(
  REPO_ROOT_DEFAULT,
  '.vowen/scripts/check/ignored-files-are-untracked.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/paths.mts'),
).href
const UNTRACK_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/checks/untrack-offenders.mts'),
).href

interface ExecFileCall {
  args: readonly string[]
  cmd: string
  options: unknown
}

const MOCK_KEY = Symbol.for('vowen.test.ignoredFilesAreUntrackedMocks')
const mockState = {
  execFileCalls: [] as ExecFileCall[],
  execFileHandler: () => ({ error: null as Error | null, stdout: '' }),
  executeUntrackHandler: (
    _actions: readonly UntrackAction[],
    _cwd: string,
  ): UntrackExecFailure[] => [],
  repoRoot: REPO_ROOT_DEFAULT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ignored-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.ignoredFilesAreUntrackedMocks')
          export function execFile(cmd, args, options, callback) {
            const state = globalThis[key]
            state.execFileCalls.push({ cmd, args, options })
            const res = state.execFileHandler(cmd, args, options)
            if (res.error) {
              callback(res.error, '', res.error.message)
              return
            }
            callback(null, { stdout: res.stdout, stderr: '' })
          }
        `,
      }
    }
    if (url === 'mock:ignored-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)}
          const key = Symbol.for('vowen.test.ignoredFilesAreUntrackedMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:ignored-untrack') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(UNTRACK_URL)}
          const key = Symbol.for('vowen.test.ignoredFilesAreUntrackedMocks')
          export function executeUntrackActions(actions, cwd) {
            return globalThis[key].executeUntrackHandler(actions, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:ignored-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ignored-paths' }
      }
      if (specifier === '../checks/untrack-offenders.mts') {
        return { shortCircuit: true, url: 'mock:ignored-untrack' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { TRACKED_BUNDLE_EXEMPTIONS, findTrackedIgnoredFiles, main, planFix } =
  await import('../../../../.vowen/scripts/check/ignored-files-are-untracked.mts')

const stateWithSetters = mockState as typeof mockState & {
  setRepoRoot?: (value: string) => void
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupMainTest(t: {
  after: (fn: () => void) => void
  mock: { method: Function }
}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ignored-unit-'))
  const origArgv = process.argv
  const origExitCode = process.exitCode
  const origExecHandler = mockState.execFileHandler
  const origUntrackHandler = mockState.executeUntrackHandler
  stateWithSetters.setRepoRoot?.(dir)
  mockState.execFileCalls.length = 0

  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    mockState.execFileHandler = origExecHandler
    mockState.executeUntrackHandler = origUntrackHandler
    stateWithSetters.setRepoRoot?.(REPO_ROOT_DEFAULT)
    rmSync(dir, { recursive: true, force: true })
  })

  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })

  return {
    dir,
    stderr: () => stderrChunks.join(''),
    stdout: () => stdoutChunks.join(''),
  }
}

describe('ignored-files-are-untracked', () => {
  it('filters exemptions, skips empty lines, normalizes slashes, and sorts results', () => {
    const input = [
      '',
      TRACKED_BUNDLE_EXEMPTIONS[0]!,
      'z\\nested\\file.log',
      TRACKED_BUNDLE_EXEMPTIONS[1]!,
      'a/cache.bin',
      '',
    ].join('\r\n')

    assert.deepEqual(findTrackedIgnoredFiles(input), [
      'a/cache.bin',
      'z/nested/file.log',
    ])
    assert.deepEqual(findTrackedIgnoredFiles(''), [])
  })

  it('plans force-remove untrack actions for offenders', () => {
    assert.deepEqual(planFix([]), [])
    assert.deepEqual(planFix(['a.log', 'dir/b.bin']), [
      { cmd: 'git', args: ['update-index', '--force-remove', '--', 'a.log'] },
      {
        cmd: 'git',
        args: ['update-index', '--force-remove', '--', 'dir/b.bin'],
      },
    ])
  })

  it('exits 0 vacuously when git is unavailable', async t => {
    const io = setupMainTest(t)
    mockState.execFileHandler = () => ({
      error: new Error('git not found'),
      stdout: '',
    })
    process.argv = ['node', 'script.mts']
    process.exitCode = 1

    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(io.stdout(), '')
    assert.equal(io.stderr(), '')
  })

  it('logs pass message unless --quiet is passed when no offenders exist', async t => {
    const io = setupMainTest(t)
    mockState.execFileHandler = () => ({
      error: null,
      stdout: `${TRACKED_BUNDLE_EXEMPTIONS[0]!}\n`,
    })

    process.argv = ['node', 'script.mts']
    process.exitCode = 1
    await main()
    assert.equal(process.exitCode, 0)
    assert.match(io.stdout(), /no tracked path is gitignored/)

    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(io.stdout().split('\n').filter(Boolean).length, 1)
  })

  it('fails with diagnostics when offenders exist without --fix or with manual dispositions', async t => {
    const io = setupMainTest(t)
    mockState.execFileHandler = () => ({
      error: null,
      stdout: 'dist/out.js\n.env.local\n',
    })

    process.argv = ['node', 'script.mts']
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(io.stderr(), /2 tracked path\(s\) are matched by \.gitignore:/)
    assert.match(io.stderr(), /dist\/out\.js/)

    for (const flags of [
      ['--fix'],
      ['--fix', '--reinclude'],
      ['--fix', '--untrack', '--reinclude'],
    ]) {
      process.argv = ['node', 'script.mts', ...flags]
      process.exitCode = 0
      await main()
      assert.equal(process.exitCode, 1)
      assert.match(io.stderr(), /--fix needs a disposition/)
    }
  })

  it('applies --fix --untrack, reports step failures, and decides exit from re-check', async t => {
    const io = setupMainTest(t)
    let callCount = 0
    mockState.execFileHandler = () => {
      callCount += 1
      return { error: null, stdout: callCount === 1 ? 'dist/a.js\n' : '' }
    }
    mockState.executeUntrackHandler = () => []
    process.argv = ['node', 'script.mts', '--fix', '--untrack']
    process.exitCode = 1
    await main()
    assert.equal(process.exitCode, 0)
    assert.match(io.stdout(), /no tracked path is gitignored/)

    callCount = 0
    mockState.execFileHandler = () => {
      callCount += 1
      if (callCount === 1) {
        return { error: null, stdout: 'dist/a.js\n' }
      }
      return { error: new Error('recheck failed'), stdout: '' }
    }
    process.exitCode = 1
    await main()
    assert.equal(process.exitCode, 0)

    mockState.execFileHandler = () => ({ error: null, stdout: 'dist/a.js\n' })
    mockState.executeUntrackHandler = actions => [
      { action: actions[0]!, detail: 'index locked' },
    ]
    process.exitCode = 0
    await main()
    assert.equal(process.exitCode, 1)
    assert.match(
      io.stderr(),
      /fix step failed: git update-index --force-remove -- dist\/a\.js — index locked/,
    )
    assert.match(
      io.stderr(),
      /1 tracked path\(s\) are matched by \.gitignore after --fix --untrack:/,
    )
  })

  it('executes the CLI entrypoint via isMainModule with mocked git', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ignored-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const hookPath = path.join(dir, 'preload.mjs')
    writeFileSync(
      hookPath,
      `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(TARGET_URL)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === 'node:child_process') {
      return { shortCircuit: true, url: 'mock:cli-ignored-cp' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-ignored-cp') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function execFile(_cmd, _args, _options, callback) {
            callback(null, { stdout: '', stderr: '' })
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
      'utf8',
    )

    const res = spawnSync(
      process.execPath,
      ['--import', hookPath, TARGET_PATH],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /no tracked path is gitignored/)
  })
})
