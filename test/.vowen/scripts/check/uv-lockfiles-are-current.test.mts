import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { UV_EXCLUDE_NEWER_SOAK } from '../../../../packages/ai/catalog/hooks/vowen/_shared/uv-config.mts'

interface UvLockfilesMockState {
  errorMessages: string[]
  failMessages: string[]
  gitSync: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: unknown }
  logMessages: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.uv-lockfiles-are-current.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/uv-lockfiles-are-current.mts'),
).href

const mockState: UvLockfilesMockState = {
  errorMessages: [],
  failMessages: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  logMessages: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:uv-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.uv-lockfiles-are-current.test.mocks')]
          export function gitSync(args, options) {
            return state.gitSync(args, options)
          }
        `,
      }
    }
    if (url === 'mock:uv-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.uv-lockfiles-are-current.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:uv-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:uv-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.uv-lockfiles-are-current.test.mocks')]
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
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:uv-git-exec' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:uv-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:uv-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:uv-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/uv-lockfiles-are-current.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  mockState.errorMessages.length = 0
  mockState.failMessages.length = 0
  mockState.gitSync = () => ({ status: 0, stdout: '' })
  mockState.logMessages.length = 0
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('uv-lockfiles-are-current', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('passes vacuously when git returns non-zero, throws, or finds no uv projects', t => {
    mockState.gitSync = () => ({ status: 1, stdout: '' })
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logMessages[0] ?? '', /no uv projects in this repo/)

    mockState.logMessages.length = 0
    mockState.gitSync = () => {
      throw new Error('git unavailable')
    }
    main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logMessages[0] ?? '', /no uv projects in this repo/)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-uv-nonuv-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const plainPyproject = path.join(dir, 'pyproject.toml')
    writeFileSync(plainPyproject, '[project]\nname = "plain"\n', 'utf8')

    mockState.logMessages.length = 0
    mockState.gitSync = () => ({
      status: 0,
      stdout: Buffer.from(`  ${plainPyproject}  \n\n`),
    })
    main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logMessages[0] ?? '', /no uv projects in this repo/)
  })

  it('passes when all uv projects ship uv.lock and the configured soak window', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-uv-pass-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const pkgDir = path.join(dir, 'pkg')
    mkdirSync(pkgDir, { recursive: true })
    const pyprojectPath = path.join(pkgDir, 'pyproject.toml')
    writeFileSync(
      pyprojectPath,
      `[project]\nname = "pkg"\n\n[tool.uv]\nexclude-newer = "${UV_EXCLUDE_NEWER_SOAK}"\n`,
      'utf8',
    )
    writeFileSync(path.join(pkgDir, 'uv.lock'), 'version = 1\n', 'utf8')

    mockState.gitSync = () => ({ status: 0, stdout: `${pyprojectPath}\n` })
    main()
    assert.equal(process.exitCode, 0)
    assert.match(
      mockState.logMessages[0] ?? '',
      /1 uv project\(s\) compliant \(uv\.lock \+ exclude-newer\)/,
    )
  })

  it('fails with exitCode 1 when a uv project is missing uv.lock or exclude-newer', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-uv-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const pyprojectPath = path.join(dir, 'pyproject.toml')
    writeFileSync(
      pyprojectPath,
      '[project]\nname = "broken"\n\n[tool.uv]\n',
      'utf8',
    )

    mockState.gitSync = () => ({ status: 0, stdout: pyprojectPath })
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(
      mockState.failMessages[0]!,
      new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    )
    assert.ok(
      mockState.errorMessages.some(m =>
        m.includes('1 uv project(s) non-compliant'),
      ),
    )
    assert.ok(mockState.errorMessages.some(m => m.includes('missing uv.lock')))
    assert.ok(mockState.errorMessages.some(m => m.includes('exclude-newer')))
  })
})
