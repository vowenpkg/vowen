import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-prettierignore-'))

const MOCK_KEY = Symbol.for('vowen.test.prettierignoreGlobsMocks')
const mockState = {
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
  setRepoRoot: undefined as ((value: string) => void) | undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:prettierignore-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prettierignoreGlobsMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:prettierignore-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:prettierignore-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prettierignoreGlobsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/prettierignore-globs-are-anchored.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:prettierignore-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:prettierignore-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:prettierignore-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findUnanchoredGlobs } =
  await import('../../../../.vowen/scripts/check/prettierignore-globs-are-anchored.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('prettierignore-globs-are-anchored', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    mockState.setRepoRoot?.(tmpRoot)
  })

  it('skips comments, blanks, opt-outs, slashless names, single trailing-slash dirs, and **/-anchored globs', () => {
    const content = [
      '',
      '  ',
      '# comment',
      'node_modules/',
      '!coverage/',
      '*.min.js',
      '**/bootstrap/vowen.mts',
      '!**/bootstrap/keep.mts',
      'local/only.txt # anchor-ok',
      '!local/keep.txt # anchor-ok',
    ].join('\r\n')

    assert.deepEqual(findUnanchoredGlobs(content), [])
  })

  it('flags unanchored positive and negated slashed globs with 1-based line numbers', () => {
    const content = [
      'bootstrap/vowen.mts',
      'a/b/',
      '/root-anchored',
      '!neg/file.ts',
      '!neg/dir/',
    ].join('\n')

    assert.deepEqual(findUnanchoredGlobs(content), [
      { line: 1, pattern: 'bootstrap/vowen.mts', negation: false },
      { line: 2, pattern: 'a/b/', negation: false },
      { line: 3, pattern: '/root-anchored', negation: false },
      { line: 4, pattern: '!neg/file.ts', negation: true },
      { line: 5, pattern: '!neg/dir/', negation: true },
    ])
  })

  it('runs main() via entrypoint for missing, clean, quiet, and failing .prettierignore files', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prettier-repo-'))
    t.after(() => rmSync(repoDir, { recursive: true, force: true }))
    mockState.setRepoRoot?.(repoDir)

    const stdoutLines: string[] = []
    const stderrLines: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutLines.push(String(chunk))
      return true
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrLines.push(String(chunk))
      return true
    })

    // Missing ignore file: silent no-op, exitCode unchanged.
    process.argv = ['node', 'prettierignore-globs-are-anchored.mts']
    entry.fn()
    assert.equal(stdoutLines.length, 0)
    assert.equal(stderrLines.length, 0)

    // Clean ignore file: logs success when not --quiet.
    const ignoreDir = path.join(repoDir, '.config', 'vowen')
    mkdirSync(ignoreDir, { recursive: true })
    const ignoreFile = path.join(ignoreDir, '.prettierignore')
    writeFileSync(ignoreFile, '**/dist/\nnode_modules/\n', 'utf8')

    entry.fn()
    assert.match(
      stdoutLines.join(''),
      /all slashed patterns are \*\*\/-anchored/,
    )

    stdoutLines.length = 0
    process.argv = ['node', 'prettierignore-globs-are-anchored.mts', '--quiet']
    entry.fn()
    assert.equal(stdoutLines.length, 0)

    // Failing ignore file: logs positive and negated unanchored fixes and sets exitCode = 1.
    writeFileSync(ignoreFile, 'foo/bar.ts\n!baz/qux.ts\n', 'utf8')
    process.argv = ['node', 'prettierignore-globs-are-anchored.mts']
    entry.fn()
    assert.equal(process.exitCode, 1)
    const combinedStderr = stderrLines.join('')
    assert.match(
      combinedStderr,
      /2 slashed pattern\(s\) that silently match nothing/,
    )
    assert.match(combinedStderr, /use \*\*\/foo\/bar\.ts/)
    assert.match(combinedStderr, /use !\*\*\/baz\/qux\.ts/)
  })
})
