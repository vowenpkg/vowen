import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-fetch-exec-'))

const MOCK_KEY = Symbol.for('vowen.test.committedFetchExecMocks')
const mockState = {
  debugCalls: [] as Array<{ ns: string; args: unknown[] }>,
  fails: [] as string[],
  logs: [] as string[],
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
  spawnResult: { stdout: '' as string | undefined },
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fetch-exec-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.committedFetchExecMocks')].repoRoot`,
      }
    }
    if (url === 'mock:fetch-exec-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:fetch-exec-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedFetchExecMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:fetch-exec-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedFetchExecMocks')]
          export function getScriptLogger() {
            return {
              fail: msg => state.fails.push(msg),
              log: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:fetch-exec-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedFetchExecMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ args, ns })
          }
        `,
      }
    }
    if (url === 'mock:fetch-exec-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.committedFetchExecMocks')]
          export async function spawn() {
            return state.spawnResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/committed-scripts-have-no-fetch-exec.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:fetch-exec-spawn' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findFetchExecInPackageScripts, findFetchExecLines, main } =
  await import('../../../../.vowen/scripts/check/committed-scripts-have-no-fetch-exec.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRepo, { force: true, recursive: true })
})

function resetMocks(): void {
  mockState.debugCalls = []
  mockState.fails = []
  mockState.logs = []
  mockState.spawnResult = { stdout: '' }
}

const NPX_WORD = ['n', 'px'].join('')
const PNX_WORD = ['p', 'nx'].join('')
const BUNX_WORD = ['bun', 'x'].join('')

describe('committed-scripts-have-no-fetch-exec', () => {
  it('findFetchExecLines detects banned forms and ignores safe patterns and waivers', () => {
    const clean = [
      'pnpm exec-migrate-db',
      `VOWEN_CLI_MODE=${NPX_WORD}`,
      '# oxlint-disable-next-line vowen/no-fetch-exec-in-committed-files -- allowed in doc',
      `  ${NPX_WORD} cowsay hi`,
      `${PNX_WORD} foo # oxlint-disable-line vowen/no-fetch-exec-in-committed-files -- own-line`,
    ].join('\n')
    assert.deepEqual(findFetchExecLines('run.sh', clean), [])

    const firstLineWaived = `${BUNX_WORD} bar # oxlint-disable-line vowen/no-fetch-exec-in-committed-files -- waived`
    assert.deepEqual(findFetchExecLines('first.sh', firstLineWaived), [])

    const dirty = [
      'echo ok',
      '  pnpm exec vitest\r',
      `  ${NPX_WORD} tsc`,
      'bun x tool',
      'npm create vite@latest',
    ].join('\n')
    assert.deepEqual(findFetchExecLines('scripts/ci.sh', dirty), [
      {
        file: 'scripts/ci.sh',
        label: 'pnpm exec',
        line: 2,
        text: 'pnpm exec vitest',
      },
      {
        file: 'scripts/ci.sh',
        label: NPX_WORD,
        line: 3,
        text: `${NPX_WORD} tsc`,
      },
      {
        file: 'scripts/ci.sh',
        label: 'bun x',
        line: 4,
        text: 'bun x tool',
      },
      {
        file: 'scripts/ci.sh',
        label: 'npm create',
        line: 5,
        text: 'npm create vite@latest',
      },
    ])
  })

  it('findFetchExecInPackageScripts handles malformed JSON, non-object shapes, and scripts values', () => {
    assert.deepEqual(
      findFetchExecInPackageScripts('package.json', '{not json'),
      [],
    )
    assert.deepEqual(findFetchExecInPackageScripts('package.json', 'null'), [])
    assert.deepEqual(
      findFetchExecInPackageScripts(
        'package.json',
        JSON.stringify({ name: 'a' }),
      ),
      [],
    )
    assert.deepEqual(
      findFetchExecInPackageScripts(
        'package.json',
        JSON.stringify({ scripts: null }),
      ),
      [],
    )
    assert.deepEqual(
      findFetchExecInPackageScripts(
        'package.json',
        JSON.stringify({
          dependencies: { [`${BUNX_WORD}-something`]: '1.0.0' },
          scripts: {
            badType: 42,
            clean: 'node build.mjs',
            lint: 'pnpm dlx oxlint',
          },
        }),
      ),
      [
        {
          file: 'package.json',
          label: 'pnpm dlx',
          line: 0,
          text: 'scripts.lint: pnpm dlx oxlint',
        },
      ],
    )
  })

  it('main handles clean tracked files, missing/unreadable entries, and logs debug message', async () => {
    resetMocks()
    const cleanRoot = path.join(tmpRepo, 'clean-case')
    mkdirSync(path.join(cleanRoot, 'scripts'), { recursive: true })
    mkdirSync(path.join(cleanRoot, 'test'), { recursive: true })
    mkdirSync(path.join(cleanRoot, 'dir.sh'), { recursive: true })
    writeFileSync(path.join(cleanRoot, 'scripts', 'ok.sh'), 'echo ok\n', 'utf8')
    writeFileSync(
      path.join(cleanRoot, 'test', 'ignored.sh'),
      `${NPX_WORD} should-ignore\n`,
      'utf8',
    )
    writeFileSync(
      path.join(cleanRoot, 'foo-package.json'),
      JSON.stringify({ scripts: { bad: `${NPX_WORD} nope` } }),
      'utf8',
    )
    writeFileSync(
      path.join(cleanRoot, 'package.json'),
      JSON.stringify({ scripts: { test: 'node --test' } }),
      'utf8',
    )

    mockState.spawnResult = { stdout: undefined }
    await main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    resetMocks()
    mockState.spawnResult = {
      stdout: [
        'clean-case/test/ignored.sh',
        'clean-case/foo-package.json',
        'clean-case/missing.sh',
        'clean-case/dir.sh',
        'clean-case/scripts/ok.sh',
        'clean-case/package.json',
      ].join('\0'),
    }
    await main()
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
  })

  it('main reports hits across shell scripts, workflows, and package.json and sets exitCode = 1', async () => {
    const previousExitCode = process.exitCode
    try {
      resetMocks()
      const dirtyRoot = path.join(tmpRepo, 'dirty-case')
      mkdirSync(path.join(dirtyRoot, '.github', 'workflows'), {
        recursive: true,
      })
      mkdirSync(path.join(dirtyRoot, 'scripts'), { recursive: true })
      writeFileSync(
        path.join(dirtyRoot, 'scripts', 'run.sh'),
        `#!/usr/bin/env bash\nyarn dlx cowsay\n`,
        'utf8',
      )
      writeFileSync(
        path.join(dirtyRoot, '.github', 'workflows', 'ci.yml'),
        `steps:\n  - run: ${BUNX_WORD} turbo\n`,
        'utf8',
      )
      writeFileSync(
        path.join(dirtyRoot, 'package.json'),
        JSON.stringify({ scripts: { dev: 'pnpm create next-app' } }),
        'utf8',
      )

      process.exitCode = 0
      mockState.spawnResult = {
        stdout: [
          'dirty-case/scripts/run.sh',
          'dirty-case/.github/workflows/ci.yml',
          'dirty-case/package.json',
        ].join('\0'),
      }
      await main()

      assert.equal(process.exitCode, 1)
      assert.equal(mockState.fails.length, 1)
      const output = mockState.logs.join('\n')
      assert.ok(
        output.includes(
          'dirty-case/scripts/run.sh:2: [yarn dlx] yarn dlx cowsay',
        ),
      )
      assert.ok(
        output.includes(
          `dirty-case/.github/workflows/ci.yml:2: [${BUNX_WORD}] - run: ${BUNX_WORD} turbo`,
        ),
      )
      assert.ok(
        output.includes(
          'dirty-case/package.json: [pnpm create] scripts.dev: pnpm create next-app',
        ),
      )
    } finally {
      process.exitCode = previousExitCode
    }
  })

  it('wires isMainModule entrypoint guard to runMain', async () => {
    resetMocks()
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /shell script/)
    assert.match(call.meta.help, /committed-scripts-have-no-fetch-exec/)
    await call.fn()
    assert.equal(mockState.debugCalls.length, 1)
  })
})
