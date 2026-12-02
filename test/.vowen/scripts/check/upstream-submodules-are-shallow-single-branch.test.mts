import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ShallowMockState {
  failMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.upstream-submodules-are-shallow-single-branch.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_PATH = path.join(
  SCRIPTS_DIR,
  'check/upstream-submodules-are-shallow-single-branch.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-shallow-init-'))
const mockState: ShallowMockState = {
  failMessages: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:shallow-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-shallow-single-branch.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:shallow-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-shallow-single-branch.test.mocks')]
          export function getScriptLogger() {
            return {
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:shallow-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:shallow-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-shallow-single-branch.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(TARGET_URL)) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:shallow-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:shallow-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:shallow-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:shallow-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

process.argv = ['node', 'script.mts']
const { findOffenders } =
  await import('../../../../.vowen/scripts/check/upstream-submodules-are-shallow-single-branch.mts')
process.argv = [...originalArgv]

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.repoRoot = initialRepo
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('upstream-submodules-are-shallow-single-branch', () => {
  it('registers entrypoint with runMain', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('findOffenders flags upstream/ submodules missing branch or shallow and ignores others', () => {
    const gitmodules = [
      '[submodule "no-path"]',
      '  url = https://example.com/no-path.git',
      '[submodule "vendor/other"]',
      '  path = vendor/other',
      '[submodule "nested"]',
      '  path = packages/foo/upstream/bar',
      '[submodule "upstream/good"]',
      '  path = upstream/good',
      '  branch = v1.0.0',
      '  shallow = true',
      '[submodule "upstream/no-branch"]',
      '  path = upstream\\no-branch',
      '  shallow = true',
      '[submodule "upstream/no-shallow"]',
      '  path = upstream/no-shallow',
      '  branch = v2.0.0',
      '[submodule "upstream/neither"]',
      '  path = upstream/neither',
    ].join('\n')

    assert.deepEqual(findOffenders(gitmodules), [
      {
        name: 'upstream/no-branch',
        line: 11,
        path: 'upstream/no-branch',
        missing: ['branch = <tracking-ref>'],
      },
      {
        name: 'upstream/no-shallow',
        line: 14,
        path: 'upstream/no-shallow',
        missing: ['shallow = true'],
      },
      {
        name: 'upstream/neither',
        line: 17,
        path: 'upstream/neither',
        missing: ['branch = <tracking-ref>', 'shallow = true'],
      },
    ])
  })

  it('main handles missing .gitmodules and compliant .gitmodules', () => {
    const mainVerbose = mockState.runMainCalls[0]!.fn
    const gitmodulesPath = path.join(initialRepo, '.gitmodules')
    rmSync(gitmodulesPath, { force: true })

    mainVerbose()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logMessages[0] ?? '', /no \.gitmodules/)

    mockState.logMessages.length = 0
    writeFileSync(
      gitmodulesPath,
      '[submodule "upstream/ok"]\n  path = upstream/ok\n  branch = v1.2.3\n  shallow = true\n',
      'utf8',
    )

    mainVerbose()
    assert.equal(process.exitCode, 0)
    assert.match(
      mockState.logMessages[0] ?? '',
      /every upstream\/ reference submodule is shallow single-branch/,
    )
  })

  it('CLI --quiet suppresses clean-pass messages for missing and compliant .gitmodules', t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shallow-quiet-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
    const hookCode = `
      import { registerHooks } from 'node:module'
      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:child-paths') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export const REPO_ROOT = ' + JSON.stringify(process.env.TEST_REPO_ROOT),
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === ${JSON.stringify(TARGET_URL)} && specifier === '../paths.mts') {
            return { shortCircuit: true, url: 'mock:child-paths' }
          }
          return nextResolve(specifier, context)
        },
      })
    `
    const importUrl = `data:text/javascript;base64,${Buffer.from(hookCode).toString('base64')}`

    const missingRun = spawnSync(
      process.execPath,
      ['--import', importUrl, TARGET_PATH, '--quiet'],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: { ...process.env, TEST_REPO_ROOT: tmpDir },
      },
    )
    assert.equal(missingRun.status, 0)
    assert.equal(missingRun.stdout, '')

    writeFileSync(
      path.join(tmpDir, '.gitmodules'),
      '[submodule "upstream/ok"]\n  path = upstream/ok\n  branch = v1.2.3\n  shallow = true\n',
      'utf8',
    )
    const cleanRun = spawnSync(
      process.execPath,
      ['--import', importUrl, TARGET_PATH, '--quiet'],
      {
        cwd: tmpDir,
        encoding: 'utf8',
        env: { ...process.env, TEST_REPO_ROOT: tmpDir },
      },
    )
    assert.equal(cleanRun.status, 0)
    assert.equal(cleanRun.stdout, '')
  })

  it('main exits 1 and reports each non-compliant upstream submodule', () => {
    const mainVerbose = mockState.runMainCalls[0]!.fn
    writeFileSync(
      path.join(initialRepo, '.gitmodules'),
      '[submodule "upstream/bad"]\n  path = upstream/bad\n',
      'utf8',
    )

    mainVerbose()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.failMessages.length, 2)
    assert.match(
      mockState.failMessages[0]!,
      /\[submodule "upstream\/bad"\] \(upstream\/bad\) is missing/,
    )
    assert.match(
      mockState.failMessages[1]!,
      /1 upstream reference submodule\(s\) not shallow single-branch/,
    )
  })
})
