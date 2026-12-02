import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT_DEFAULT = fileURLToPath(new URL('../../../..', import.meta.url))
const TARGET_PATH = path.join(
  REPO_ROOT_DEFAULT,
  '.vowen/scripts/check/hooks-have-unit-tests.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/paths.mts'),
).href

const MOCK_KEY = Symbol.for('vowen.test.hooksHaveUnitTestsMocks')
const mockState = {
  ownsRelocatedTests: true,
  repoRoot: REPO_ROOT_DEFAULT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hooks-have-unit-tests-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from ${JSON.stringify(PATHS_URL)}
          const key = Symbol.for('vowen.test.hooksHaveUnitTestsMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          export let OWNS_RELOCATED_TESTS = globalThis[key].ownsRelocatedTests
          globalThis[key].setRepoRoot = value => {
            REPO_ROOT = value
          }
          globalThis[key].setOwnsRelocatedTests = value => {
            OWNS_RELOCATED_TESTS = value
          }
          export * from ${JSON.stringify(PATHS_URL)}
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:hooks-have-unit-tests-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { main, scanHooks } =
  await import('../../../../.vowen/scripts/check/hooks-have-unit-tests.mts')

const stateWithSetters = mockState as typeof mockState & {
  setOwnsRelocatedTests?: (value: boolean) => void
  setRepoRoot?: (value: string) => void
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hooks-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeHook(root: string, seg: 'repo' | 'vowen', name: string): void {
  const dir = path.join(root, '.claude', 'hooks', seg, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'index.mts'), 'export {}\n', 'utf8')
}

function createCliHarness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hooks-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hookPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    hookPath,
    `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(TARGET_URL)}
const pathsUrl = ${JSON.stringify(PATHS_URL)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from ${JSON.stringify(PATHS_URL)}
          export const REPO_ROOT = process.env.TEST_REPO_ROOT
          export const OWNS_RELOCATED_TESTS = true
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  return {
    run(
      repoRoot: string,
      args: string[] = [],
      extraEnv: Record<string, string> = {},
    ) {
      return spawnSync(
        process.execPath,
        ['--import', hookPath, TARGET_PATH, ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TEST_REPO_ROOT: repoRoot,
            ...extraEnv,
          },
        },
      )
    },
  }
}

describe('hooks-have-unit-tests', () => {
  it('returns no gaps when ownsRelocatedTests is false via option or module constant', t => {
    const root = makeTempRepo(t)
    writeHook(root, 'vowen', 'untested-hook')

    assert.deepEqual(scanHooks(root, { ownsRelocatedTests: false }), [])

    stateWithSetters.setOwnsRelocatedTests?.(false)
    t.after(() => {
      stateWithSetters.setOwnsRelocatedTests?.(true)
    })
    assert.deepEqual(scanHooks(root), [])
  })

  it('skips directories without index.mts and passes hooks with sufficient test cases', t => {
    const root = makeTempRepo(t)
    mkdirSync(path.join(root, '.claude', 'hooks', 'vowen', 'not-a-hook'), {
      recursive: true,
    })
    mkdirSync(path.join(root, '.claude', 'hooks', 'vowen', '_shared'), {
      recursive: true,
    })
    writeHook(root, 'vowen', 'good-vowen-hook')
    writeHook(root, 'repo', 'good-repo-hook')

    const vowenTestPath = path.join(
      root,
      'test',
      'vowen',
      'unit',
      'hooks',
      'good-vowen-hook',
      'index.test.mts',
    )
    mkdirSync(path.dirname(vowenTestPath), { recursive: true })
    writeFileSync(
      vowenTestPath,
      `it('fires', () => {})\nit('passes', () => {})\n`,
      'utf8',
    )

    const repoTestPath = path.join(
      root,
      'test',
      'repo',
      'unit',
      'hooks',
      'good-repo-hook.test.mts',
    )
    mkdirSync(path.dirname(repoTestPath), { recursive: true })
    writeFileSync(
      repoTestPath,
      `test('fires', () => {})\ntest('passes', () => {})\n`,
      'utf8',
    )

    assert.deepEqual(scanHooks(root, { ownsRelocatedTests: true }), [])
  })

  it('reports missing tests and token tests', t => {
    const root = makeTempRepo(t)
    writeHook(root, 'vowen', 'missing-test-hook')
    writeHook(root, 'repo', 'token-test-hook')

    const tokenTestPath = path.join(
      root,
      'test',
      'repo',
      'integration',
      'hooks',
      'token-test-hook.test.mts',
    )
    mkdirSync(path.dirname(tokenTestPath), { recursive: true })
    writeFileSync(tokenTestPath, `it('only one case', () => {})\n`, 'utf8')

    const gaps = scanHooks(root, { ownsRelocatedTests: true })
    assert.equal(gaps.length, 2)
    assert.equal(gaps[0]!.name, 'missing-test-hook')
    assert.match(gaps[0]!.reason, /no test under/)
    assert.equal(gaps[1]!.name, 'token-test-hook')
    assert.match(gaps[1]!.reason, /token test — only 1 case\(s\)/)
  })

  it('runs main() in-process for pass, --quiet, and fail paths', t => {
    const root = makeTempRepo(t)
    writeHook(root, 'vowen', 'ok-hook')
    const testPath = path.join(
      root,
      'test',
      'vowen',
      'unit',
      'hooks',
      'ok-hook.test.mts',
    )
    mkdirSync(path.dirname(testPath), { recursive: true })
    writeFileSync(testPath, `it('a', () => {})\nit('b', () => {})\n`, 'utf8')

    const origArgv = process.argv
    const origDebug = process.env['SOCKET_DEBUG']
    const origExitCode = process.exitCode
    stateWithSetters.setRepoRoot?.(root)
    t.after(() => {
      process.argv = origArgv
      process.exitCode = origExitCode
      stateWithSetters.setRepoRoot?.(REPO_ROOT_DEFAULT)
      if (origDebug === undefined) {
        delete process.env['SOCKET_DEBUG']
      } else {
        process.env['SOCKET_DEBUG'] = origDebug
      }
    })

    const infoCalls: unknown[][] = []
    const stderrChunks: string[] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      infoCalls.push(args)
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    process.argv = ['node', 'script.mts']
    process.exitCode = 0
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(infoCalls.length, 1)
    assert.match(String(infoCalls[0]![0]), /every hook carries tests/)

    infoCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(infoCalls.length, 0)

    writeHook(root, 'repo', 'bad-hook')
    process.argv = ['node', 'script.mts']
    process.exitCode = 0
    main()
    assert.equal(process.exitCode, 1)
    const stderr = stderrChunks.join('')
    assert.match(stderr, /hooks missing thorough tests/)
    assert.match(stderr, /bad-hook/)
  })

  it('executes the CLI entrypoint via isMainModule for pass and fail repos', t => {
    const harness = createCliHarness(t)
    const root = makeTempRepo(t)
    writeHook(root, 'vowen', 'cli-hook')
    const testPath = path.join(
      root,
      'test',
      'vowen',
      'unit',
      'hooks',
      'cli-hook.test.mts',
    )
    mkdirSync(path.dirname(testPath), { recursive: true })
    writeFileSync(testPath, `it('a', () => {})\nit('b', () => {})\n`, 'utf8')

    const passRes = harness.run(root, [], { SOCKET_DEBUG: 'vowen:check' })
    assert.equal(passRes.status, 0, passRes.stderr)
    assert.match(passRes.stdout, /every hook carries tests/)

    const quietRes = harness.run(root, ['--quiet'], {
      SOCKET_DEBUG: 'vowen:check',
    })
    assert.equal(quietRes.status, 0, quietRes.stderr)
    assert.equal(quietRes.stdout, '')

    writeHook(root, 'repo', 'untested-cli-hook')
    const failRes = harness.run(root)
    assert.equal(failRes.status, 1)
    assert.match(failRes.stderr, /untested-cli-hook/)
  })
})
