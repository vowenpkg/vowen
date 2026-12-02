import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-memories-codified-'))
const tmpHome = path.join(tmpRoot, 'claude-home')
const tmpRepo = path.join(tmpRoot, 'repo')
mkdirSync(tmpHome, { recursive: true })
mkdirSync(tmpRepo, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.memoriesCodifiedMocks')
const mockState = {
  claudeHome: tmpHome,
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:memories-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memoriesCodifiedMocks')]
          export const CLAUDE_HOME = state.claudeHome
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:memories-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:memories-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.memoriesCodifiedMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/memories-are-codified-at-commit.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:memories-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:memories-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:memories-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findUncodifiedMemories, isCodified, main, memoryStoreDir, memoryType } =
  await import('../../../../.vowen/scripts/check/memories-are-codified-at-commit.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('memories-are-codified-at-commit', () => {
  it('derives memoryStoreDir for POSIX and Windows paths with default and custom home', () => {
    assert.equal(
      memoryStoreDir('/Users/dev/project'),
      path.join(tmpHome, 'projects', '-Users-dev-project', 'memory'),
    )
    assert.equal(
      memoryStoreDir('C:\\Users\\dev\\project', '/custom/home'),
      path.join('/custom/home', 'projects', 'C:-Users-dev-project', 'memory'),
    )
  })

  it('detects enforcement stamps and frontmatter types', () => {
    assert.equal(
      isCodified('---\ntype: feedback\nenforcement: vowen/rule\n---\n'),
      true,
    )
    assert.equal(
      isCodified('---\nmetadata:\n  enforcement: n/a — preference\n---\n'),
      true,
    )
    assert.equal(isCodified('---\ntype: feedback\nenforcement:\n---\n'), false)
    assert.equal(isCodified('---\ntype: feedback\n---\n'), false)

    assert.equal(memoryType('---\ntype: feedback\n---\n'), 'feedback')
    assert.equal(
      memoryType('---\nmetadata:\n  type: project\n---\n'),
      'project',
    )
    assert.equal(memoryType('---\nname: missing-type\n---\n'), undefined)
  })

  it('scans a memory store directory and sorts uncodified codifiable entries', t => {
    assert.deepEqual(
      findUncodifiedMemories(path.join(tmpRoot, 'missing-dir')),
      {
        candidates: 0,
        uncodified: [],
      },
    )

    const storeDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mem-scan-'))
    t.after(() => rmSync(storeDir, { recursive: true, force: true }))

    writeFileSync(path.join(storeDir, 'MEMORY.md'), '# index\n', 'utf8')
    writeFileSync(path.join(storeDir, 'notes.txt'), 'type: feedback\n', 'utf8')
    mkdirSync(path.join(storeDir, 'unreadable.md'))
    writeFileSync(
      path.join(storeDir, 'user.md'),
      '---\ntype: user\n---\n',
      'utf8',
    )
    writeFileSync(
      path.join(storeDir, 'no-type.md'),
      '---\nname: x\n---\n',
      'utf8',
    )
    writeFileSync(
      path.join(storeDir, 'codified.md'),
      '---\ntype: feedback\nenforcement: deferred #123\n---\n',
      'utf8',
    )
    writeFileSync(
      path.join(storeDir, 'z-uncodified.md'),
      '---\ntype: project\n---\n',
      'utf8',
    )
    writeFileSync(
      path.join(storeDir, 'a-uncodified.md'),
      '---\ntype: feedback\nenforcement:   \n---\n',
      'utf8',
    )

    assert.deepEqual(findUncodifiedMemories(storeDir), {
      candidates: 3,
      uncodified: ['a-uncodified.md', 'z-uncodified.md'],
    })
  })

  it('handles skipped, passing, and strict-failing main() runs plus entrypoint guard', t => {
    const prevProjectDir = process.env['CLAUDE_PROJECT_DIR']
    const prevExitCode = process.exitCode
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
      delete process.env['CLAUDE_PROJECT_DIR']
      process.exitCode = undefined

      // No memory store exists yet for tmpRepo under tmpHome -> skipped cleanly.
      assert.equal(mockState.runMainCalls.length, 1)
      mockState.runMainCalls[0]!.fn()
      assert.match(stdoutChunks.join(''), /skipped \(no memory store/)
      assert.equal(process.exitCode, undefined)

      // Custom project + claudeHome with codified memory -> OK.
      stdoutChunks.length = 0
      const projectDir = path.join(tmpRoot, 'proj-ok')
      const customHome = path.join(tmpRoot, 'custom-claude-home')
      const memDir = memoryStoreDir(projectDir, customHome)
      mkdirSync(memDir, { recursive: true })
      writeFileSync(
        path.join(memDir, 'rule.md'),
        '---\ntype: feedback\nenforcement: vowen/rule\n---\n',
        'utf8',
      )
      process.env['CLAUDE_PROJECT_DIR'] = projectDir
      main({ claudeHome: customHome })
      assert.match(stdoutChunks.join(''), /OK — all 1 codifiable memories/)
      assert.equal(process.exitCode, undefined)

      // Add an uncodified memory -> warns and sets exitCode = 1.
      writeFileSync(
        path.join(memDir, 'missing.md'),
        '---\ntype: project\n---\n',
        'utf8',
      )
      main({ claudeHome: customHome })
      const errOut = stderrChunks.join('')
      assert.match(errOut, /1\/2 codifiable memories are UNCODIFIED/)
      assert.match(errOut, /  missing\.md/)
      assert.match(errOut, /Pair each with an enforcer/)
      assert.equal(process.exitCode, 1)
    } finally {
      if (prevProjectDir === undefined) {
        delete process.env['CLAUDE_PROJECT_DIR']
      } else {
        process.env['CLAUDE_PROJECT_DIR'] = prevProjectDir
      }
      process.exitCode = prevExitCode
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })
})
