import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { RuleTester } from '../../shared/rule-tester.mts'

const REGJSPARSER_MOCK = `
function parsePart(pattern, state) {
  const body = []
  let branches = null
  while (state.i < pattern.length) {
    const ch = pattern[state.i]
    if (ch === '\\\\') {
      const next = pattern[state.i + 1] || ''
      state.i += 2
      if (/^[1-9]$/.test(next) || next === 'k') {
        body.push({ type: 'reference' })
      } else {
        body.push({ type: 'value' })
      }
      continue
    }
    if (ch === '[') {
      state.i += 1
      while (state.i < pattern.length && pattern[state.i] !== ']') {
        if (pattern[state.i] === '\\\\') state.i += 1
        state.i += 1
      }
      state.i += 1
      body.push({ type: 'characterClass' })
      continue
    }
    if (ch === '(') {
      state.i += 1
      let behavior = 'normal'
      if (pattern[state.i] === '?') {
        state.i += 1
        const c = pattern[state.i]
        if (c === ':') { behavior = 'ignore'; state.i += 1 }
        else if (c === '=') { behavior = 'lookahead'; state.i += 1 }
        else if (c === '!') { behavior = 'negativeLookahead'; state.i += 1 }
        else if (c === '<') {
          state.i += 1
          if (pattern[state.i] === '=') { behavior = 'lookbehind'; state.i += 1 }
          else if (pattern[state.i] === '!') { behavior = 'negativeLookbehind'; state.i += 1 }
          else {
            behavior = 'normal'
            while (state.i < pattern.length && pattern[state.i] !== '>') state.i += 1
            state.i += 1
          }
        }
      }
      const inner = parsePart(pattern, state)
      body.push({ type: 'group', behavior, body: [inner] })
      continue
    }
    if (ch === ')') {
      state.i += 1
      break
    }
    if (ch === '|') {
      if (!branches) branches = [{ type: 'alternative', body: [...body] }]
      else branches.push({ type: 'alternative', body: [...body] })
      body.length = 0
      state.i += 1
      continue
    }
    if (ch === '*' || ch === '+' || ch === '?') {
      const prev = body.pop()
      state.i += 1
      body.push(prev ? { type: 'quantifier', body: [prev] } : { type: 'value' })
      continue
    }
    state.i += 1
    body.push({ type: 'value' })
  }
  if (branches) {
    branches.push({ type: 'alternative', body })
    return { type: 'disjunction', body: branches }
  }
  return { type: 'alternative', body }
}

export default {
  parse(pattern) {
    if (pattern === '__INVALID_MOCK__') {
      throw new SyntaxError('mock parse error')
    }
    return parsePart(pattern, { i: 0 })
  },
}
`

describe('require-regex-comment', () => {
  it('requires an adjacent comment on complex regex literals outside test files', () => {
    const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'regjs-preload-'))
    try {
      const mockPath = path.join(tmpdir, 'regjsparser-mock.mjs')
      const preloadPath = path.join(tmpdir, 'preload.mts')
      writeFileSync(mockPath, REGJSPARSER_MOCK)
      writeFileSync(
        preloadPath,
        `import { registerHooks } from 'node:module'\nregisterHooks({\n  resolve(specifier, ctx, nextResolve) {\n    if (specifier === 'regjsparser') {\n      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockPath).href)} }\n    }\n    return nextResolve(specifier, ctx)\n  },\n})\n`,
      )

      new RuleTester().run('require-regex-comment', undefined, {
        nodeImports: [preloadPath],
        valid: [
          {
            filename: 'src/simple.mts',
            code: [
              'export const NUM = 42',
              'export const SIMPLE = /^\\d+$/',
              'export const ONE_ALT = /tar|tgz/',
              'export const ONE_LOOK = /(?=foo)bar/',
              'export const PARSE_ERR = /__INVALID_MOCK__/',
              '',
            ].join('\n'),
          },
          {
            filename: 'src/explained.mts',
            code: [
              '// Matches alpha or beta followed by digits.',
              'export const EXPLAINED = /(alpha|beta)(\\d+)/',
              'export const TRAILING = /(alpha|beta)(\\d+)/ // trailing explanation',
              'export const INLINE_WAIVED = /(alpha|beta)(\\d+)/ // oxlint-disable-line vowen/require-regex-comment',
              '// oxlint-disable-next-line vowen/require-regex-comment -- waived above',
              'export const ABOVE_WAIVED = /(alpha|beta)(\\d+)/',
              '// Matches across lead-in opener and unrelated directive.',
              '// oxlint-disable-next-line vowen/personal-path-placeholders',
              'export const MULTILINE =',
              '  /(alpha|beta)(\\d+)/',
              '',
            ].join('\n'),
          },
          {
            filename: 'src/sample.test.mts',
            code: 'export const IN_TEST = /([a-z]|0)+/\n',
          },
        ],
        invalid: [
          {
            filename: 'src/complex.mts',
            code: 'export const BAD = /(alpha|beta)(\\d+)/gi\n',
            output:
              '// Regex parts: capturing group with 2-branch alternation, then capturing group; flags: global, case-insensitive.\nexport const BAD = /(alpha|beta)(\\d+)/gi\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            filename: 'src/lookarounds.mts',
            code: 'export const PASS = /(?=.*[A-Z])(?=.*\\d)/\n',
            output:
              '// Regex parts: positive lookahead, then positive lookahead.\nexport const PASS = /(?=.*[A-Z])(?=.*\\d)/\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            filename: 'src/disjunction.mts',
            code: 'export const DISJ = /(?:[\\s,{]|^)/\n',
            output:
              '// Regex parts: non-capturing group with 2-branch alternation.\nexport const DISJ = /(?:[\\s,{]|^)/\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            filename: 'src/look-and-group.mts',
            code: 'export const LG = /(?=foo)(bar)/\n',
            output:
              '// Regex parts: positive lookahead, then capturing group.\nexport const LG = /(?=foo)(bar)/\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            filename: 'src/backref.mts',
            code: 'const x = 1\n\nexport const BR = /(\\w+)\\1/\n',
            output:
              'const x = 1\n\n// Regex parts: capturing group, then backreference.\nexport const BR = /(\\w+)\\1/\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            // Synthesized comment must be hoisted ABOVE an existing lint directive
            // so `oxlint-disable-next-line` continues to target the code line.
            filename: 'src/unexplained-directive.mts',
            code: 'const a = 1\n// oxlint-disable-next-line vowen/personal-path-placeholders\nexport const RE = /(alpha|beta)(\\d+)/\n',
            output:
              'const a = 1\n// Regex parts: capturing group with 2-branch alternation, then capturing group.\n// oxlint-disable-next-line vowen/personal-path-placeholders\nexport const RE = /(alpha|beta)(\\d+)/\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            // CRLF files compute exact line-start offsets without corrupting prior lines.
            filename: 'src/crlf.mts',
            code: 'const first = 1\r\nconst second = 2\r\nexport const RE = /(foo)(bar)/\r\n',
            output:
              'const first = 1\r\nconst second = 2\r\n// Regex parts: capturing group, then capturing group.\nexport const RE = /(foo)(bar)/\r\n',
            errors: [{ messageId: 'uncommented' }],
          },
          {
            // Regex inside a multi-line template literal stays report-only so
            // inserting a line comment never mutates the template text.
            filename: 'src/multiline-template.mts',
            code: 'export const msg = `hello\n${/(foo)(bar)/.test("foobar")}`\n',
            output: null,
            errors: [{ messageId: 'uncommented' }],
          },
          {
            // Oversized (> 120 chars) pattern stays report-only (AI-handled residue).
            filename: 'src/oversized.mts',
            code: `export const HUGE = /(${'a'.repeat(70)})(${'b'.repeat(70)})/\n`,
            output: null,
            errors: [{ messageId: 'uncommented' }],
          },
        ],
      })
    } finally {
      rmSync(tmpdir, { recursive: true, force: true })
    }
  })

  it('synthesizes concise AST descriptions across regex node kinds and flags', async t => {
    const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'regjs-unit-'))
    t.after(() => rmSync(tmpdir, { recursive: true, force: true }))
    const mockPath = path.join(tmpdir, 'regjsparser-mock.mjs')
    writeFileSync(mockPath, REGJSPARSER_MOCK)
    const hook = registerHooks({
      resolve(specifier, ctx, nextResolve) {
        if (specifier === 'regjsparser') {
          return {
            shortCircuit: true,
            url: pathToFileURL(mockPath).href,
          }
        }
        return nextResolve(specifier, ctx)
      },
    })
    t.after(() => hook.deregister())
    const { synthesizeRegexComment } =
      await import('../../../../../../.config/oxlint-plugin/vowen/require-regex-comment/index.mts')

    assert.equal(
      synthesizeRegexComment(
        {
          type: 'alternative',
          body: [
            { type: 'anchor', kind: 'start' },
            { type: 'anchor', kind: 'boundary' },
            { type: 'characterClass', negative: false },
            { type: 'characterClass', negative: true },
            { type: 'characterClassEscape' },
            { type: 'dot' },
            { type: 'anchor', kind: 'end' },
          ],
        },
        '^\\b[a][^b]\\d.$',
        'giu',
      ),
      'Regex parts: start anchor, then boundary anchor, then character class, then negated character class, then character class escape, then any character, plus 1 more parts; flags: global, case-insensitive, unicode.',
    )
    assert.equal(
      synthesizeRegexComment(
        {
          type: 'alternative',
          body: [
            { type: 'group', behavior: 'negativeLookahead', body: [] },
            { type: 'group', behavior: 'lookbehind', body: [] },
            { type: 'group', behavior: 'negativeLookbehind', body: [] },
            { type: 'group', behavior: 'normal', name: 'id', body: [] },
            { type: 'quantifier', body: [{ type: 'dot' }] },
            { type: 'quantifier', body: [{ type: 'value' }] },
          ],
        },
        '(?!a)(?<=b)(?<!c)(?<id>d).+x+',
        '',
      ),
      'Regex parts: negative lookahead, then positive lookbehind, then negative lookbehind, then named group id, then repeated any character, then quantified token.',
    )
    assert.equal(
      synthesizeRegexComment(
        {
          type: 'disjunction',
          body: [{ type: 'alternative' }, { type: 'alternative' }],
        },
        'a|b',
        '',
      ),
      'Regex parts: 2-branch alternation.',
    )
    assert.equal(
      synthesizeRegexComment({ type: 'alternative', body: [] }, 'abc', ''),
      undefined,
    )
    assert.equal(
      synthesizeRegexComment({ type: 'value' }, 'a'.repeat(121), ''),
      undefined,
    )
  })
})
