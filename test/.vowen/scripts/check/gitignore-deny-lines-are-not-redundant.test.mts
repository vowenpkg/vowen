import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const tmpEntryRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-gitignore-deny-entry-'),
)

const MOCK_KEY = Symbol.for('vowen.test.gitignoreDenyLinesMocks')
const mockState = {
  argv: [] as string[],
  errors: [] as string[],
  groupDepth: 0,
  logs: [] as string[],
  repoRoot: tmpEntryRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: ScriptMeta
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gitignore-deny-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitignoreDenyLinesMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:gitignore-deny-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:gitignore-deny-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitignoreDenyLinesMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:gitignore-deny-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitignoreDenyLinesMocks')]
          export function getScriptArgs() {
            return state.argv
          }
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(message),
              group: () => {
                state.groupDepth += 1
              },
              groupEnd: () => {
                state.groupDepth -= 1
              },
              log: message => state.logs.push(message),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/gitignore-deny-lines-are-not-redundant.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-deny-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-deny-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-deny-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gitignore-deny-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DENY_ALL_PATTERN,
  TRAVERSAL_NEGATION,
  gitignoreFindings,
  gitignorePatternPrefix,
  gitignorePrefixesOverlap,
  isGitignorePattern,
  runCheck,
} =
  await import('../../../../.vowen/scripts/check/gitignore-deny-lines-are-not-redundant.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpEntryRepo, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.argv = []
  mockState.errors.length = 0
  mockState.groupDepth = 0
  mockState.logs.length = 0
}

describe('gitignore-deny-lines-are-not-redundant', () => {
  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(DENY_ALL_PATTERN, '*')
    assert.equal(TRAVERSAL_NEGATION, '!*/')
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('extracts normalized pattern prefixes', () => {
    assert.equal(gitignorePatternPrefix('!/.claude/hooks/'), '.claude/hooks')
    assert.equal(gitignorePatternPrefix('  /.vowen/tmp/**  '), '.vowen/tmp')
    assert.equal(gitignorePatternPrefix('*.log'), '')
    assert.equal(gitignorePatternPrefix('/a/b//'), 'a/b')
    assert.equal(gitignorePatternPrefix('foo[0].txt'), 'foo')
    assert.equal(gitignorePatternPrefix('bar?.txt'), 'bar')
  })

  it('detects overlapping and disjoint gitignore prefixes', () => {
    assert.equal(gitignorePrefixesOverlap('a', 'a'), true)
    assert.equal(gitignorePrefixesOverlap('', 'a/b'), true)
    assert.equal(gitignorePrefixesOverlap('a/b', ''), true)
    assert.equal(gitignorePrefixesOverlap('a/b/c', 'a/b'), true)
    assert.equal(gitignorePrefixesOverlap('a/b', 'a/b/c'), true)
    assert.equal(gitignorePrefixesOverlap('src', 'src2'), false)
    assert.equal(gitignorePrefixesOverlap('src', 'dist'), false)
  })

  it('identifies pattern lines versus comments and blanks', () => {
    assert.equal(isGitignorePattern(''), false)
    assert.equal(isGitignorePattern('   '), false)
    assert.equal(isGitignorePattern('  # comment'), false)
    assert.equal(isGitignorePattern('  *  '), true)
  })

  it('flags missing deny-all header and redundant deny lines', () => {
    const missingHeader = gitignoreFindings([
      '# header',
      'dist/',
      'node_modules/',
    ])
    assert.equal(missingHeader.length, 1)
    assert.equal(missingHeader[0]?.line, 1)
    assert.match(
      missingHeader[0]?.reason ?? '',
      /does not open deny-by-default/,
    )

    const valid = gitignoreFindings([
      '# deny-by-default',
      '*',
      '!*/',
      '!.claude/',
      '.claude/local.json',
      '!README.md',
    ])
    assert.deepEqual(valid, [])

    const redundant = gitignoreFindings([
      '*',
      '!*/',
      'dist/',
      '!.claude/',
      '!.gitignore',
    ])
    assert.deepEqual(redundant, [
      {
        line: 3,
        reason:
          'the leading deny-everything already covers this path and no earlier negation re-includes it',
        text: 'dist/',
      },
    ])
  })

  it('runs check against .gitignore in json and text report modes', async () => {
    const gitignorePath = path.join(tmpEntryRepo, '.gitignore')

    // Clean in default text mode
    resetMocks()
    writeFileSync(gitignorePath, '*\n!*/\n!README.md\n', 'utf8')
    assert.equal(await runCheck(), 0)
    assert.equal(mockState.errors.length, 0)
    assert.equal(mockState.logs.length, 0)

    // Clean in --json mode
    resetMocks()
    mockState.argv = ['--json']
    assert.equal(await runCheck(), 0)
    assert.deepEqual(JSON.parse(mockState.logs[0]!), { findings: [] })

    // Dirty in --json mode -> exit 1
    resetMocks()
    mockState.argv = ['--json']
    writeFileSync(gitignorePath, '*\n!*/\ndist/\n', 'utf8')
    assert.equal(await runCheck(), 1)
    const parsed = JSON.parse(mockState.logs[0]!) as {
      findings: Array<{ line: number; text: string }>
    }
    assert.equal(parsed.findings.length, 1)
    assert.equal(parsed.findings[0]?.text, 'dist/')

    // Dirty in text report mode -> logs errors in group, returns 0 (MODE === 'report')
    resetMocks()
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.groupDepth, 0)
    assert.equal(mockState.errors.length, 5)
    assert.match(
      mockState.errors[0]!,
      /1 \.gitignore deny line\(s\) decide nothing\./,
    )
    assert.match(mockState.errors[4]!, /^3 dist\/ - /)
  })
})
