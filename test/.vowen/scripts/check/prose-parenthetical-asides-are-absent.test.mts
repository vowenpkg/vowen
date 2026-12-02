import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface AsidesMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  gitSyncResult: { status: number; stdout: Buffer | string | null | undefined }
  isMain: boolean
  lastGitCall?:
    | { args: readonly string[]; options: Record<string, unknown> }
    | undefined
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')
const state: AsidesMockState = {
  debugs: [],
  errors: [],
  fails: [],
  gitSyncResult: { status: 0, stdout: '' },
  isMain: true,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/prose-parenthetical-asides-are-absent.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:asides-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:asides-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:asides-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:asides-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:asides-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:asides-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:asides-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import process from 'node:process'
          const s = globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')]
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:asides-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:asides-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')]
          export function gitSync(args, options) {
            s.lastGitCall = { args, options }
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === 'mock:asides-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')]
          export let REPO_ROOT = ''
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:asides-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:asides-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseParentheticalAsidesAreAbsent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectMarkdownFiles,
  findAsideParentheticals,
  findProseAsides,
  isAsideParenthetical,
  main,
  scanFiles,
  scanMarkdown,
} =
  await import('../../../../.vowen/scripts/check/prose-parenthetical-asides-are-absent.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('prose-parenthetical-asides-are-absent', () => {
  afterEach(() => {
    state.debugs.length = 0
    state.errors.length = 0
    state.fails.length = 0
    state.gitSyncResult = { status: 0, stdout: '' }
    state.lastGitCall = undefined
    state.setRepoRoot?.('')
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('classifies appositive aside parentheticals vs legal markers and code', () => {
    assert.equal(isAsideParenthetical('   '), false)
    assert.equal(isAsideParenthetical('e.g. the other option here'), false)
    assert.equal(isAsideParenthetical('the foo = bar baz'), false)
    assert.equal(isAsideParenthetical('some non appositive clause here'), false)
    assert.equal(isAsideParenthetical('the short one'), false)
    assert.equal(isAsideParenthetical('THE ALL CAPS WORDS'), false)
    assert.equal(
      isAsideParenthetical('the yoga-open-tui Rust crate exposed via napi'),
      true,
    )
  })

  it('extracts top-level aside parentheticals including nested parens', () => {
    assert.deepEqual(
      findAsideParentheticals(
        'Ignore ) stray and (short) and (the outer (inner) prose clause) and (unclosed',
      ),
      ['the outer (inner) prose clause'],
    )
  })

  it('scanMarkdown respects allow-file, allow-line, code fences, and inline code', () => {
    assert.deepEqual(
      scanMarkdown(
        'The tool (the really helpful helper tool) <!-- prose-parens: allow-file -->',
      ),
      [],
    )

    const md = [
      '```md',
      'Fenced (the fenced prose aside example)',
      '```',
      '~~~',
      'Tilde fenced (the tilde prose aside example)',
      '~~~',
      'Allowed line (the allowed prose aside example) <!-- prose-parens: allow -->',
      'Inline code `(the inline code aside example)` stays clean.',
      'Real hit (the actual explanatory prose aside) here.',
    ].join('\r\n')

    assert.deepEqual(scanMarkdown(md), [
      { line: 9, text: 'the actual explanatory prose aside' },
    ])
  })

  it('collectMarkdownFiles handles git failures, non-string stdout, and exclusions', () => {
    state.gitSyncResult = { status: 1, stdout: 'a.md\0' }
    assert.deepEqual(collectMarkdownFiles('/repo'), [])

    state.gitSyncResult = {
      status: 0,
      stdout: Buffer.from(
        'docs\\z.md\0\0a/fixtures/bad.md\0CHANGELOG.md\0docs/CHANGELOG-v1.md\0docs/a.md\0',
        'utf8',
      ),
    }
    assert.deepEqual(collectMarkdownFiles('/repo'), ['docs/a.md', 'docs/z.md'])
    assert.equal(state.lastGitCall?.options.cwd, '/repo')
  })

  it('scanFiles and findProseAsides skip unreadable files and sort findings', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-asides-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    mkdirSync(path.join(dir, 'docs'), { recursive: true })
    writeFileSync(
      path.join(dir, 'docs/b.md'),
      'Engine (the layout engine under test) works.\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'docs/a.md'),
      'Parser (the markdown parser under test) works.\n',
      'utf8',
    )

    assert.deepEqual(
      scanFiles(dir, ['docs/b.md', 'docs/missing.md', 'docs/a.md']),
      [
        'docs/a.md:1 — (the markdown parser under test)',
        'docs/b.md:1 — (the layout engine under test)',
      ],
    )

    state.gitSyncResult = {
      status: 0,
      stdout: 'docs/b.md\0docs/a.md\0',
    }
    assert.deepEqual(findProseAsides(dir), [
      'docs/a.md:1 — (the markdown parser under test)',
      'docs/b.md:1 — (the layout engine under test)',
    ])
  })

  it('main handles clean tracked scans, --quiet, explicit path failures, and exitCode', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-asides-main-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)

    writeFileSync(path.join(dir, 'clean.md'), 'Clean sentence.\n', 'utf8')
    writeFileSync(
      path.join(dir, 'dirty.md'),
      'Sentence (the explanatory parenthetical clause here) ends.\n',
      'utf8',
    )

    state.gitSyncResult = { status: 0, stdout: 'clean.md\0' }
    process.argv = ['node', 'script.mts']
    assert.equal(main(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[prose-parenthetical-asides-are-absent] markdown prose keeps asides out of parentheses.',
      ],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.deepEqual(state.debugs, [])

    process.argv = ['node', 'script.mts', 'dirty.md']
    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.fails, [
      '[prose-parenthetical-asides-are-absent] markdown prose tucks explanatory clauses into parenthetical asides:',
      '  dirty.md:1 — (the explanatory parenthetical clause here)',
    ])
    assert.equal(state.errors.length, 3)
  })

  it('registers CLI entrypoint with runMain when executed as main module', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-asides-cli-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)
    state.gitSyncResult = { status: 0, stdout: '' }
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /parentheses/)
    assert.equal(meta.json, 'result')
    assert.equal(fn(), 0)
  })
})
