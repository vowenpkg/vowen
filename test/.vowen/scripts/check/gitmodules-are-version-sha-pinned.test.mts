import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitmodulesPinMockState {
  errors: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitmodules-pin-'))
const MOCK_KEY = Symbol.for('vowen.test.gitmodulesAreVersionShaPinned')
const mockState: GitmodulesPinMockState = {
  errors: [],
  isMain: true,
  logs: [],
  repoRoot: tempRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/gitmodules-are-version-sha-pinned.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-pin-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-pin-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-pin-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gitmodules-pin-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gitmodules-pin-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.gitmodulesAreVersionShaPinned')].repoRoot
        `,
      }
    }
    if (url === 'mock:gitmodules-pin-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitmodulesAreVersionShaPinned')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.errors.push(String(msg)),
              info: msg => s.logs.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              warn: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:gitmodules-pin-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.gitmodulesAreVersionShaPinned')].isMain
          }
        `,
      }
    }
    if (url === 'mock:gitmodules-pin-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.gitmodulesAreVersionShaPinned')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { SCRIPT_META, findPinViolations } =
  await import('../../../../.vowen/scripts/check/gitmodules-are-version-sha-pinned.mts')

const VALID_COMMIT = '0123456789abcdef0123456789abcdef01234567'
const VALID_SHA256 =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

const VALID_GITMODULES = [
  `# llama.cpp-v26.7.0 (2026-08-05) sha256:${VALID_SHA256}`,
  '[submodule "llama.cpp"]',
  '  path = vendor/llama.cpp',
  '  url = https://github.com/ggml-org/llama.cpp.git',
  `  ref = ${VALID_COMMIT}`,
  '',
].join('\n')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepo, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.errors.length = 0
  mockState.logs.length = 0
})

describe('gitmodules-are-version-sha-pinned', () => {
  it('registers SCRIPT_META with runMain when imported as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta, SCRIPT_META)
    assert.equal(SCRIPT_META.json, 'result')
  })

  it('findPinViolations accepts valid entries and reports missing SHA, label, or sha256 stamp', () => {
    assert.deepEqual(findPinViolations(''), [])
    assert.deepEqual(findPinViolations(VALID_GITMODULES), [])

    const invalid = [
      '# bad-label sha256:short',
      '[submodule "broken"]',
      '  path = vendor/broken',
      '  url = https://example.com/broken.git',
      '  ref = deadbeef',
      '',
      '[submodule "bare"]',
      '  url = https://example.com/bare.git',
      '',
    ].join('\n')

    const violations = findPinViolations(invalid)
    assert.equal(violations.length, 2)
    assert.deepEqual(violations[0], {
      line: 2,
      name: 'broken',
      path: 'vendor/broken',
      problems: [
        'missing full 40-character commit SHA in `ref =`',
        'missing `# <slug>-v<version>` comment immediately above',
        'missing 64-character `sha256:` archive stamp',
      ],
    })
    assert.deepEqual(violations[1], {
      line: 7,
      name: 'bare',
      path: undefined,
      problems: [
        'missing full 40-character commit SHA in `ref =`',
        'missing `# <slug>-v<version>` comment immediately above',
        'missing 64-character `sha256:` archive stamp',
      ],
    })
  })

  it('main logs and succeeds when .gitmodules is absent', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])
    assert.deepEqual(mockState.logs, [
      'gitmodules-are-version-sha-pinned: no .gitmodules; nothing to check.',
    ])
  })

  it('main logs and succeeds when .gitmodules satisfies the pin contract', t => {
    const prevExitCode = process.exitCode
    const gitmodulesPath = path.join(tempRepo, '.gitmodules')
    t.after(() => {
      process.exitCode = prevExitCode
      rmSync(gitmodulesPath, { force: true })
    })

    writeFileSync(gitmodulesPath, VALID_GITMODULES, 'utf8')
    process.exitCode = undefined

    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.errors, [])
    assert.deepEqual(mockState.logs, [
      'gitmodules-are-version-sha-pinned: every submodule is SHA-pinned and version-labeled.',
    ])
  })

  it('main reports violations with and without paths and sets exitCode = 1', t => {
    const prevExitCode = process.exitCode
    const gitmodulesPath = path.join(tempRepo, '.gitmodules')
    t.after(() => {
      process.exitCode = prevExitCode
      rmSync(gitmodulesPath, { force: true })
    })

    writeFileSync(
      gitmodulesPath,
      [
        '[submodule "one"]',
        '  path = vendor/one',
        '',
        '[submodule "two"]',
        '  url = https://example.com/two.git',
        '',
      ].join('\n'),
      'utf8',
    )
    process.exitCode = undefined

    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 3)
    assert.match(
      mockState.errors[0]!,
      /\.gitmodules:1 \[submodule "one"\] \(vendor\/one\):/,
    )
    assert.match(mockState.errors[1]!, /\.gitmodules:4 \[submodule "two"\]:/)
    assert.match(mockState.errors[2]!, /2 submodule entry\(ies\) violate/)
  })
})
