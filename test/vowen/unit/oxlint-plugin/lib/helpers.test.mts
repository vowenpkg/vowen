import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getAstChildren } from '../../../../../.config/oxlint-plugin/lib/ast-children.mts'
import {
  MIN_ASIDE_WORDS,
  PARENTHETICAL_LEADIN_RE,
  hasProseWord,
  meetsAsideWordFloor,
} from '../../../../../.config/oxlint-plugin/lib/prose-parenthetical.mts'
import {
  COUNT_HEDGE_PATTERN,
  preferLibHelperMessage,
  preferPluralizeMessage,
} from '../../../../../.config/oxlint-plugin/lib/vowen/lib-messages.mts'

import type { AstNode } from '../../../../../.config/oxlint-plugin/lib/rule/types.mts'

describe('ast-children', () => {
  it('collects valid child nodes while skipping parent and non-nodes', () => {
    const childA: AstNode = { range: [2, 5], type: 'Identifier' }
    const childB: AstNode = { range: [6, 9], type: 'Identifier' }
    const parentNode: AstNode = { range: [0, 20], type: 'Program' }
    const node: AstNode = {
      body: [
        childA,
        null,
        { range: [1, 'bad'], type: 'Identifier' },
        { range: [1], type: 'Identifier' },
        { type: 'Identifier' },
        { range: [0, 1], type: 'UnknownType' },
        { range: [0, 1], type: 123 },
        'primitive',
      ],
      init: childB,
      parent: parentNode,
      range: [1, 10],
      type: 'TestNode',
    }
    const visitorKeys = {
      Identifier: [],
      Program: [],
      TestNode: ['parent', 'body', 'init'],
    }
    assert.deepEqual(getAstChildren(node, { visitorKeys }), [childA, childB])
    assert.deepEqual(
      getAstChildren({ range: [0, 1], type: 'Unregistered' }, { visitorKeys }),
      [],
    )
  })
})

describe('prose-parenthetical', () => {
  it('checks prose words, lead-ins, and word floor', () => {
    assert.equal(MIN_ASIDE_WORDS, 4)
    assert.equal(PARENTHETICAL_LEADIN_RE.test('e.g. foo'), true)
    assert.equal(PARENTHETICAL_LEADIN_RE.test('default 10'), true)
    assert.equal(PARENTHETICAL_LEADIN_RE.test('https://example.com'), true)
    assert.equal(PARENTHETICAL_LEADIN_RE.test('ordinary aside'), false)

    assert.equal(hasProseWord('see docs'), true)
    assert.equal(hasProseWord('FOO_BAR 123'), false)
    assert.equal(hasProseWord('a'), false)

    assert.equal(meetsAsideWordFloor('one two three four'), true)
    assert.equal(meetsAsideWordFloor('  one   two   three   four  '), true)
    assert.equal(meetsAsideWordFloor('one two three'), false)
  })
})

describe('vowen-lib-messages', () => {
  it('formats helper and pluralize messages', () => {
    const hedgeRe = new RegExp(COUNT_HEDGE_PATTERN)
    assert.equal(hedgeRe.test('file(s)'), true)
    assert.equal(hedgeRe.test('box(es)'), true)
    assert.equal(hedgeRe.test('entry(ies)'), true)
    assert.equal(hedgeRe.test('files'), false)

    assert.equal(
      preferLibHelperMessage({
        helpers: 'normalizePath',
        saw: 'manual replace',
        subpath: 'paths/normalize',
      }),
      'manual replace — use normalizePath from Vowen paths/normalize helper.',
    )

    assert.equal(
      preferPluralizeMessage('file(s)'),
      'file(s) hedges plurality — use pluralize from Vowen words/pluralize helper.',
    )
  })
})
