import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/sources-are-mts.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sam-suite-'))

interface LogEvent {
  kind: 'fail' | 'warn'
  message: string
}

interface MockState {
  events: LogEvent[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.sourcesAreMtsMocks')
const mockState: MockState = {
  events: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?sam-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sourcesAreMtsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sourcesAreMtsMocks')]
          const logger = {
            fail: message => state.events.push({ kind: 'fail', message }),
            warn: message => state.events.push({ kind: 'warn', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sourcesAreMtsMocks')]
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
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { findStrayTypeScript, isGitCheckout, isStrayTypeScript, main } =
  await import('../../../../.vowen/scripts/check/sources-are-mts.mts')

function initGitRepo(dir: string, files: Record<string, string>): void {
  const initRes = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(initRes.status, 0, initRes.stderr)
  const entries = Object.entries(files)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const [relPath, content] = entries[index]!
    const fullPath = path.join(dir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
  }
  const addRes = spawnSync('git', ['add', '.'], { cwd: dir, encoding: 'utf8' })
  assert.equal(addRes.status, 0, addRes.stderr)
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('sources-are-mts', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
    mockState.events.length = 0
  })

  it('classifies stray .ts paths while exempting .mts, .cts, .d.ts, fixtures, and generated files', () => {
    assert.equal(isStrayTypeScript('src/app.mts'), false)
    assert.equal(isStrayTypeScript('src/legacy.cts'), false)
    assert.equal(isStrayTypeScript(String.raw`src\types.d.ts`), false)
    assert.equal(isStrayTypeScript('test/fixtures/sample.ts'), false)
    assert.equal(isStrayTypeScript('tests/sub/fixtures/sample.ts'), false)
    assert.equal(isStrayTypeScript('src/schema.generated.ts'), false)
    assert.equal(isStrayTypeScript('template/generated/entry.ts'), false)
    assert.equal(isStrayTypeScript('src/stray.ts'), true)
    assert.equal(isStrayTypeScript(String.raw`src\stray.ts`), true)
  })

  it('skips non-git checkouts and finds only tracked stray .ts files sorted', async t => {
    const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sam-nongit-'))
    t.after(() => rmSync(nonGitDir, { force: true, recursive: true }))

    writeFileSync(path.join(nonGitDir, 'ignored.ts'), 'export {}\n', 'utf8')
    assert.equal(isGitCheckout(nonGitDir), false)
    assert.deepEqual(await findStrayTypeScript(nonGitDir), [])
    assert.equal(mockState.events[0]?.kind, 'warn')
    assert.match(mockState.events[0]?.message ?? '', /not a git checkout/)

    const gitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sam-git-'))
    t.after(() => rmSync(gitDir, { force: true, recursive: true }))

    initGitRepo(gitDir, {
      'src/b.ts': 'export const b = 2\n',
      'src/a.ts': 'export const a = 1\n',
      'src/ok.mts': 'export const ok = true\n',
      'src/types.d.ts': 'export type X = number\n',
      'test/fixtures/fixture.ts': 'export const f = 1\n',
      'src/out.generated.ts': 'export const g = 1\n',
    })
    writeFileSync(
      path.join(gitDir, 'src/untracked.ts'),
      'export const u = 1\n',
      'utf8',
    )

    assert.equal(isGitCheckout(gitDir), true)
    assert.deepEqual(await findStrayTypeScript(gitDir), [
      'src/a.ts',
      'src/b.ts',
    ])
  })

  it('runs main() in verbose-clean, quiet-clean, and failing modes', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    initGitRepo(tmpRoot, {
      'src/clean.mts': 'export const clean = true\n',
      'src/types.d.ts': 'export type Clean = boolean\n',
    })

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugCalls: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugCalls.push(args)
    })

    process.argv = ['node', 'sources-are-mts.mts']
    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 1)
    assert.match(String(debugCalls[0]?.[0]), /no stray \.ts files/)

    debugCalls.length = 0
    process.argv = ['node', 'sources-are-mts.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 0)

    mkdirSync(path.join(tmpRoot, 'src'), { recursive: true })
    writeFileSync(path.join(tmpRoot, 'src/stray.ts'), 'export {}\n', 'utf8')
    const addRes = spawnSync('git', ['add', 'src/stray.ts'], {
      cwd: tmpRoot,
      encoding: 'utf8',
    })
    assert.equal(addRes.status, 0, addRes.stderr)

    process.argv = ['node', 'sources-are-mts.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.events[0]?.kind, 'fail')
    assert.match(
      mockState.events[0]?.message ?? '',
      /1 first-party \.ts file\(s\) should be \.mts/,
    )
    assert.match(mockState.events[0]?.message ?? '', /src\/stray\.ts/)
  })

  it('answers --help and --describe --json as a CLI entrypoint', () => {
    const helpRes = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /sources-are-mts\.mts/)

    const descRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(descRes.status, 0, descRes.stderr)
    assert.match(descRes.stdout, /first-party TypeScript is \.mts/)
  })
})
