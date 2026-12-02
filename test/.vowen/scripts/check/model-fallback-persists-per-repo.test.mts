import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-model-fallback-repo-'),
)

const MOCK_KEY = Symbol.for('vowen.test.modelFallbackPerRepoMocks')
const mockState = {
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mf-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.modelFallbackPerRepoMocks')].repoRoot`,
      }
    }
    if (url === 'mock:mf-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:mf-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.modelFallbackPerRepoMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/model-fallback-persists-per-repo.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mf-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:mf-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:mf-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  extractFunctionBody,
  main,
  modelFallbackPersistsPerRepo,
  readModelFallbackSource,
} =
  await import('../../../../.vowen/scripts/check/model-fallback-persists-per-repo.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

const HOOK_REL_PARTS = [
  '.claude',
  'hooks',
  'vowen',
  'model-fallback',
  'index.mts',
]

function resetTmpRoot(): void {
  rmSync(path.join(tmpRoot, '.claude'), { recursive: true, force: true })
  rmSync(path.join(tmpRoot, 'template'), { recursive: true, force: true })
}

describe('model-fallback-persists-per-repo', () => {
  it('extracts balanced function bodies and rejects missing or unbalanced ones', () => {
    assert.equal(extractFunctionBody('const x = 1', 'function foo('), undefined)
    assert.equal(
      extractFunctionBody('function foo() return 1', 'function foo('),
      undefined,
    )
    assert.equal(
      extractFunctionBody('function foo() { if (a) { b() }', 'function foo('),
      undefined,
    )
    assert.equal(
      extractFunctionBody(
        'export async function runFallbackOnce() { if (ok) { return 1 } return 0 }',
        'export async function runFallbackOnce(',
      ),
      '{ if (ok) { return 1 } return 0 }',
    )
  })

  it('prefers template/base/universal over mirrored hook and returns undefined when absent', t => {
    t.after(resetTmpRoot)
    resetTmpRoot()

    assert.equal(readModelFallbackSource(), undefined)

    const mirrored = path.join(tmpRoot, ...HOOK_REL_PARTS)
    mkdirSync(path.dirname(mirrored), { recursive: true })
    writeFileSync(mirrored, 'mirrored source', 'utf8')
    assert.equal(readModelFallbackSource(), 'mirrored source')

    const templated = path.join(
      tmpRoot,
      'template',
      'base',
      'universal',
      ...HOOK_REL_PARTS,
    )
    mkdirSync(path.dirname(templated), { recursive: true })
    writeFileSync(templated, 'templated source', 'utf8')
    assert.equal(readModelFallbackSource(), 'templated source')
  })

  it('evaluates missing source, per-repo pass, missing repoSettingsLocalPath, and global-settings regression', t => {
    t.after(resetTmpRoot)
    resetTmpRoot()

    const missing = modelFallbackPersistsPerRepo()
    assert.equal(missing.passed, false)
    assert.equal(missing.results.length, 1)
    assert.match(missing.results[0]!.message, /not found/)

    const hookFile = path.join(
      tmpRoot,
      'template',
      'base',
      'universal',
      ...HOOK_REL_PARTS,
    )
    mkdirSync(path.dirname(hookFile), { recursive: true })

    writeFileSync(
      hookFile,
      `export async function runFallbackOnce() {
  const settingsPath = repoSettingsLocalPath(resolveProjectDir())
  return settingsPath
}`,
      'utf8',
    )
    const passing = modelFallbackPersistsPerRepo()
    assert.equal(passing.passed, true)
    assert.equal(passing.results.length, 2)
    assert.ok(passing.results.every(r => r.passed))

    writeFileSync(
      hookFile,
      `export async function runFallbackOnce() {
  const p = homeSettingsPath()
  const q = homeSettingsPath()
  return [p, q]
}`,
      'utf8',
    )
    const failing = modelFallbackPersistsPerRepo()
    assert.equal(failing.passed, false)
    assert.equal(failing.results[0]?.passed, false)
    assert.equal(failing.results[1]?.passed, false)
    assert.match(failing.results[1]!.message, /referenced 2 time\(s\)/)
  })

  it('runs main() in verbose and --quiet modes and wires entrypoint guard', async t => {
    resetTmpRoot()
    const prevArgv = process.argv
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      assert.equal(mockState.runMainCalls.length, 1)

      // Failing, verbose via entrypoint fn.
      process.argv = ['node', 'model-fallback-persists-per-repo.mts']
      assert.equal(await mockState.runMainCalls[0]!.fn(), 1)
      assert.match(
        stdoutChunks.join(''),
        /✗ the model-fallback hook is readable/,
      )

      // Failing, --quiet.
      stdoutChunks.length = 0
      stderrChunks.length = 0
      process.argv = ['node', 'model-fallback-persists-per-repo.mts', '--quiet']
      assert.equal(await main(), 1)
      assert.deepEqual(stdoutChunks, [])
      assert.match(stderrChunks.join(''), /1 check\(s\) failed/)

      // Passing, verbose and --quiet.
      const hookFile = path.join(tmpRoot, ...HOOK_REL_PARTS)
      mkdirSync(path.dirname(hookFile), { recursive: true })
      writeFileSync(
        hookFile,
        `export async function runFallbackOnce() { return repoSettingsLocalPath() }`,
        'utf8',
      )

      stdoutChunks.length = 0
      stderrChunks.length = 0
      process.argv = ['node', 'model-fallback-persists-per-repo.mts']
      assert.equal(await main(), 0)
      assert.match(stdoutChunks.join(''), /✓ runFallbackOnce/)
      assert.match(stdoutChunks.join(''), /all checks passed/)

      stdoutChunks.length = 0
      process.argv = ['node', 'model-fallback-persists-per-repo.mts', '--quiet']
      assert.equal(await main(), 0)
      assert.deepEqual(stdoutChunks, [])
      assert.deepEqual(stderrChunks, [])
    } finally {
      process.argv = prevArgv
      resetTmpRoot()
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })
})
