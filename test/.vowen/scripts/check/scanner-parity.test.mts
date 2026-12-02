import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  errors: string[]
  fails: string[]
  logs: string[]
  realTemplate: string
  redirectRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  sep: string
}

const STATE_SYMBOL = Symbol.for('vowen.test.scannerParity.state')
const REAL_TEMPLATE = path.resolve(import.meta.dirname, '../../../..')
const state: MockState = {
  errors: [],
  fails: [],
  logs: [],
  realTemplate: REAL_TEMPLATE,
  redirectRoot: '',
  runMainCalls: [],
  sep: path.sep,
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/scanner-parity.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:sp-fs' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sp-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sp-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sp-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sp-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.scannerParity.state')]
          function mapPath(p) {
            if (!s.redirectRoot || typeof p !== 'string') {
              return p
            }
            if (p === s.realTemplate || p.startsWith(s.realTemplate + s.sep)) {
              return s.redirectRoot + p.slice(s.realTemplate.length)
            }
            return p
          }
          export function readdirSync(p, opts) {
            return realFs.readdirSync(mapPath(p), opts)
          }
          export function readFileSync(p, opts) {
            return realFs.readFileSync(mapPath(p), opts)
          }
        `,
      }
    }
    if (url === 'mock:sp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scannerParity.state')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:sp-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:sp-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.scannerParity.state')]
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
  blankTypeSpaceSpan,
  declaredNames,
  findInterfaceBlockEnd,
  findTypeAliasEnd,
  isAsConstAt,
  isTypeSpaceStatementStart,
  listMtsFiles,
  main,
  readFacts,
  resolveSharedImport,
  skipCommentSpan,
  skipQuotedSpan,
  stripTypeSpace,
  typeAliasContinuationIndex,
  typeAliasDepthDelta,
} = await import('../../../../.vowen/scripts/check/scanner-parity.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  state.errors = []
  state.fails = []
  state.logs = []
  state.redirectRoot = ''
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
})

describe('scanner-parity', () => {
  it('registers entrypoint with runMain and metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
  })

  it('listMtsFiles walks .mts files, skips node_modules and test, and handles missing dirs', t => {
    const dir = makeTempDir(t)
    writeFile(path.join(dir, 'a.mts'), '')
    writeFile(path.join(dir, 'nested/b.mts'), '')
    writeFile(path.join(dir, 'ignore.js'), '')
    writeFile(path.join(dir, 'node_modules/skip.mts'), '')
    writeFile(path.join(dir, 'test/skip.mts'), '')

    const files = listMtsFiles(dir).toSorted()
    assert.deepEqual(files, [
      path.join(dir, 'a.mts'),
      path.join(dir, 'nested/b.mts'),
    ])
    assert.deepEqual(listMtsFiles(path.join(dir, 'does-not-exist')), [])
  })

  it('resolveSharedImport keeps only relative .mts imports under _shared/', () => {
    const fromFile = '/repo/.git-hooks/check.mts'
    assert.equal(resolveSharedImport(fromFile, 'node:fs'), undefined)
    assert.equal(resolveSharedImport(fromFile, './_shared/a.js'), undefined)
    assert.equal(resolveSharedImport(fromFile, './helper.mts'), undefined)
    assert.equal(
      resolveSharedImport(fromFile, './_shared/core.mts'),
      path.resolve('/repo/.git-hooks/_shared/core.mts'),
    )
  })

  it('declaredNames extracts identifier names from declaration nodes', () => {
    assert.deepEqual(declaredNames(undefined), [])
    assert.deepEqual(
      declaredNames({
        end: 10,
        id: { name: 'fn' },
        start: 0,
        type: 'FunctionDeclaration',
      }),
      ['fn'],
    )
    assert.deepEqual(
      declaredNames({
        end: 10,
        id: null,
        start: 0,
        type: 'ClassDeclaration',
      }),
      [],
    )
    assert.deepEqual(
      declaredNames({
        declarations: [
          { id: { name: 'a', type: 'Identifier' } },
          { id: { type: 'ObjectPattern' } },
        ],
        end: 10,
        start: 0,
        type: 'VariableDeclaration',
      }),
      ['a'],
    )
    assert.deepEqual(
      declaredNames({
        end: 10,
        start: 0,
        type: 'VariableDeclaration',
      }),
      [],
    )
    assert.deepEqual(
      declaredNames({
        end: 10,
        start: 0,
        type: 'ExpressionStatement',
      }),
      [],
    )
  })

  it('comment, quote, and type-space helper functions handle boundaries and continuations', () => {
    const buf = 'ab\r\ncd'.split('')
    blankTypeSpaceSpan(buf, 0, 5)
    assert.equal(buf.join(''), '  \r\n d')

    assert.equal(skipCommentSpan('x', 0, 1), -1)
    assert.equal(skipCommentSpan('// hi\nx', 0, 7), 5)
    assert.equal(skipCommentSpan('// eof', 0, 6), 6)
    assert.equal(skipCommentSpan('/* ok */x', 0, 9), 8)
    assert.equal(skipCommentSpan('/* eof', 0, 6), 7)
    assert.equal(skipCommentSpan('/x', 0, 2), -1)

    assert.equal(skipQuotedSpan('x', 0, 1), -1)
    assert.equal(skipQuotedSpan("'a\\'b'x", 0, 7), 6)
    assert.equal(skipQuotedSpan('"a\\"b"x', 0, 7), 6)
    assert.equal(skipQuotedSpan('`a\\`b`x', 0, 7), 6)
    assert.equal(skipQuotedSpan("'eof", 0, 4), 5)

    assert.equal(isAsConstAt('as const', 0), true)
    assert.equal(isAsConstAt('x as const;', 2), true)
    assert.equal(isAsConstAt('has const', 1), false)
    assert.equal(isAsConstAt('as constant', 0), false)

    assert.equal(isTypeSpaceStatementStart(''), true)
    assert.equal(isTypeSpaceStatementStart(';'), true)
    assert.equal(isTypeSpaceStatementStart('{'), true)
    assert.equal(isTypeSpaceStatementStart('}'), true)
    assert.equal(isTypeSpaceStatementStart('='), false)

    assert.equal(findInterfaceBlockEnd(' Foo { a: { b: 1 } }x', 0, 21), 20)
    assert.equal(findInterfaceBlockEnd(' Open { a: 1', 0, 12), 12)

    assert.equal(typeAliasDepthDelta('('), 1)
    assert.equal(typeAliasDepthDelta('['), 1)
    assert.equal(typeAliasDepthDelta('{'), 1)
    assert.equal(typeAliasDepthDelta('<'), 1)
    assert.equal(typeAliasDepthDelta(')'), -1)
    assert.equal(typeAliasDepthDelta(']'), -1)
    assert.equal(typeAliasDepthDelta('}'), -1)
    assert.equal(typeAliasDepthDelta('>'), -1)
    assert.equal(typeAliasDepthDelta('x'), 0)

    assert.equal(typeAliasContinuationIndex('  | B', 0, 5), 2)
    assert.equal(typeAliasContinuationIndex('  & B', 0, 5), 2)
    assert.equal(typeAliasContinuationIndex('  . B', 0, 5), 2)
    assert.equal(typeAliasContinuationIndex('  , B', 0, 5), 2)
    assert.equal(typeAliasContinuationIndex('  const x = 1', 0, 13), -1)

    assert.equal(findTypeAliasEnd(' A = Map<string, number>;x', 0, 26), 25)
    assert.equal(findTypeAliasEnd(' A = B\n  | C\nconst x = 1', 0, 24), 12)
    assert.equal(findTypeAliasEnd(' A = string', 0, 11), 11)
  })

  it('stripTypeSpace blanks type-space declarations while preserving comments, strings, and expressions', () => {
    const src = [
      '// interface NotBlanked {}',
      '/* type NotBlanked = string */',
      "const s = 'interface X {} type Y = 1'",
      'const arr = [1, 2] as const;',
      'export interface Box { nested: { v: number } }',
      'declare type Id = string | number',
      'type Union =\n  | "a"\n  | "b"',
      'const value = type',
      'export const KEEP = 1',
    ].join('\n')

    const stripped = stripTypeSpace(src)
    assert.match(stripped, /\/\/ interface NotBlanked/)
    assert.match(stripped, /\/\* type NotBlanked = string \*\//)
    assert.match(stripped, /'interface X \{\} type Y = 1'/)
    assert.doesNotMatch(stripped, /as const\b/)
    assert.doesNotMatch(stripped, /interface Box/)
    assert.doesNotMatch(stripped, /type Id/)
    assert.doesNotMatch(stripped, /type Union/)
    assert.match(stripped, /const value = type/)
    assert.match(stripped, /export const KEEP = 1/)
  })

  it('readFacts handles missing files, AST parsing, and regex fallback', t => {
    const dir = makeTempDir(t)
    const missing = readFacts(path.join(dir, 'missing.mts'), 'git-hooks')
    assert.equal(missing.sharedImports.size, 0)
    assert.equal(missing.declared.size, 0)

    const astFile = path.join(dir, '.git-hooks/ast.mts')
    writeFile(
      astFile,
      [
        "import { foo } from './_shared/shared.mts'",
        "import fs from 'node:fs'",
        "export { bar } from './_shared/reexp.mts'",
        'export interface Ignored { a: number }',
        'export function pubFn() { return foo }',
        'export class PubClass {}',
        'export const pubVar = 1',
        'function privFn() {}',
        'export { privFn }',
      ].join('\n'),
    )
    const astFacts = readFacts(astFile, 'git-hooks')
    assert.equal(astFacts.parsedBy, 'ast')
    assert.deepEqual([...astFacts.sharedImports].toSorted(), [
      path.join(dir, '.git-hooks/_shared/reexp.mts'),
      path.join(dir, '.git-hooks/_shared/shared.mts'),
    ])
    assert.equal(astFacts.declared.has('pubFn'), true)
    assert.equal(astFacts.declared.has('PubClass'), true)
    assert.equal(astFacts.declared.has('pubVar'), true)
    assert.equal(astFacts.declared.has('privFn'), true)
    assert.equal(astFacts.exported.has('pubFn'), true)
    assert.equal(astFacts.exported.has('PubClass'), true)
    assert.equal(astFacts.exported.has('pubVar'), true)
    assert.equal(astFacts.exported.has('privFn'), true)

    const regexFile = path.join(dir, '.claude/hooks/regex.mts')
    writeFile(
      regexFile,
      [
        "import { foo } from './_shared/shared.mts'",
        "export { bar } from './_shared/other.mts'",
        'const = ;',
        'export async function regexFn() {}',
        'class RegexClass {}',
        'const localConst = 1',
        'export const exportedConst: number = 2',
        'export { RegexClass, localConst as aliased }',
        'export {}',
      ].join('\n'),
    )
    const regexFacts = readFacts(regexFile, 'claude-hooks')
    assert.equal(regexFacts.parsedBy, 'regex')
    assert.deepEqual([...regexFacts.sharedImports].toSorted(), [
      path.join(dir, '.claude/hooks/_shared/other.mts'),
      path.join(dir, '.claude/hooks/_shared/shared.mts'),
    ])
    assert.equal(regexFacts.declared.has('regexFn'), true)
    assert.equal(regexFacts.declared.has('RegexClass'), true)
    assert.equal(regexFacts.declared.has('localConst'), true)
    assert.equal(regexFacts.declared.has('exportedConst'), true)
    assert.equal(regexFacts.exported.has('regexFn'), true)
    assert.equal(regexFacts.exported.has('exportedConst'), true)
    assert.equal(regexFacts.exported.has('RegexClass'), true)
    assert.equal(regexFacts.exported.has('localConst'), true)
  })

  it('main passes when shared modules are clean across trees (AST and regex fallback)', t => {
    const dir = makeTempDir(t)
    state.redirectRoot = dir

    writeFile(
      path.join(dir, '.git-hooks/_shared/shared.mts'),
      [
        'export function sharedMatcher() { return true }',
        'function privateHelper() { return false }',
      ].join('\n'),
    )
    writeFile(
      path.join(dir, '.git-hooks/_shared/git-only.mts'),
      'export const GIT_ONLY = 1\n',
    )
    writeFile(
      path.join(dir, '.git-hooks/commit.mts'),
      [
        "import { sharedMatcher } from './_shared/shared.mts'",
        "import { GIT_ONLY } from './_shared/git-only.mts'",
        "import { ext } from '../_shared/outside.mts'",
        'function privateHelper() { return sharedMatcher() && GIT_ONLY && ext }',
      ].join('\n'),
    )
    writeFile(
      path.join(dir, '.claude/hooks/edit.mts'),
      [
        "import { sharedMatcher } from '../../.git-hooks/_shared/shared.mts'",
        "import { ext } from '../../_shared/outside.mts'",
        'export const ok = sharedMatcher() || ext',
      ].join('\n'),
    )
    writeFile(
      path.join(dir, '.claude/hooks/unrelated.mts'),
      'export function sharedMatcher() { return true }\n',
    )

    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(state.fails.length, 0)
    assert.equal(state.logs.length, 1)
    assert.match(
      state.logs[0] ?? '',
      /2 cross-tree shared module\(s\); none re-forked \(all AST-parsed\)/,
    )

    state.logs = []
    writeFile(
      path.join(dir, '.claude/hooks/fallback.mts'),
      [
        "import { sharedMatcher } from '../../.git-hooks/_shared/shared.mts'",
        'const = ;',
        'export const ok = sharedMatcher()',
      ].join('\n'),
    )
    main()
    assert.equal(process.exitCode, 0)
    assert.match(state.logs[0] ?? '', /1 via regex extractor/)
  })

  it('main fails with exitCode = 1 when a consumer re-declares an exported symbol of a cross-tree shared module', t => {
    const dir = makeTempDir(t)
    state.redirectRoot = dir

    writeFile(
      path.join(dir, '.git-hooks/_shared/matcher.mts'),
      'export function detectDrift() { return true }\n',
    )
    writeFile(
      path.join(dir, '.git-hooks/hook.mts'),
      "export { detectDrift } from './_shared/matcher.mts'\n",
    )
    writeFile(
      path.join(dir, '.claude/hooks/hook.mts'),
      [
        "import { detectDrift as _unused } from '../../.git-hooks/_shared/matcher.mts'",
        'function detectDrift() { return false }',
        'export { detectDrift }',
      ].join('\n'),
    )

    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0] ?? '', /re-declares `detectDrift`/)
    assert.match(state.fails[1] ?? '', /1 re-fork\(s\)/)
    assert.deepEqual(state.errors, [''])
  })
})
