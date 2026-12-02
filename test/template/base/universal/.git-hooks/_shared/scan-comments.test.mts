import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commentTextOf,
  scanPrProcessComments,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-comments.mts'

describe('commentTextOf', () => {
  it('extracts whole-line comments across supported syntaxes', () => {
    assert.deepEqual(commentTextOf('  // hello world', { block: false }), {
      comment: 'hello world',
      block: false,
    })
    assert.deepEqual(commentTextOf('//! rust doc', { block: false }), {
      comment: 'rust doc',
      block: false,
    })
    assert.deepEqual(commentTextOf('  # shell heading', { block: false }), {
      comment: 'shell heading',
      block: false,
    })
    assert.deepEqual(commentTextOf('#!/usr/bin/env node', { block: false }), {
      comment: '',
      block: false,
    })
    assert.deepEqual(commentTextOf('<!-- html note -->', { block: false }), {
      comment: 'html note',
      block: false,
    })
    assert.deepEqual(commentTextOf('/* one liner */', { block: false }), {
      comment: 'one liner',
      block: false,
    })
    assert.deepEqual(commentTextOf(' * jsdoc line', { block: false }), {
      comment: 'jsdoc line',
      block: false,
    })
  })

  it('tracks multi-line block comment state across lines', () => {
    const open = commentTextOf('/* start of block', { block: false })
    assert.deepEqual(open, { comment: 'start of block', block: true })

    const bodyStar = commentTextOf(' * middle line', { block: true })
    assert.deepEqual(bodyStar, { comment: 'middle line', block: true })

    const bodyPlain = commentTextOf('plain body line', { block: true })
    assert.deepEqual(bodyPlain, { comment: 'plain body line', block: true })

    const close = commentTextOf('end of block */ const x = 1', { block: true })
    assert.deepEqual(close, { comment: 'end of block ', block: false })
  })

  it('extracts trailing comments while ignoring openers inside quoted strings', () => {
    assert.deepEqual(
      commentTextOf('const url = "https://example.com" // trailing note', {
        block: false,
      }),
      { comment: 'trailing note', block: false },
    )
    assert.deepEqual(
      commentTextOf('const esc = \'a\\\'//b\' + "x\\"//y" + `t//z`', {
        block: false,
      }),
      { comment: '', block: false },
    )
    assert.deepEqual(
      commentTextOf('<div /> <!-- trailing html -->', { block: false }),
      { comment: 'trailing html', block: false },
    )
    assert.deepEqual(
      commentTextOf('code(); /* inline block */', { block: false }),
      { comment: 'inline block', block: false },
    )
    assert.deepEqual(
      commentTextOf('code(); /* inline open', { block: false }),
      { comment: 'inline open', block: true },
    )
    assert.deepEqual(
      commentTextOf('const s = "/* inside string */"', { block: false }),
      { comment: '', block: false },
    )
  })
})

describe('scanPrProcessComments', () => {
  it('flags Tier-1 step sequences, quest idioms, and PR-process issue refs', () => {
    const source = [
      '//! Step 4 of the net perf quest (#5419)',
      '// Step 2 ([#5638]) replaced the per-read Vec',
      'const u = "/* step 4 of the quest */"',
      '// the perf rework trims allocations',
      '// quest #42 tracked this',
      '// resolves #101',
      '// follow-up to #202',
      '// merged in #303',
      'code(); /* reverts #404',
      'continuation step 1 of the quest',
      '*/',
    ].join('\n')

    const hits = scanPrProcessComments(source)
    assert.deepEqual(
      hits.map(h => h.lineNumber),
      [1, 2, 4, 5, 6, 7, 8, 9, 10],
    )
  })

  it('flags Tier-2 lone issue refs with process verbs unless upstream Node provenance is present', () => {
    const source = [
      '// merged #88 into the node-resolver',
      '// #5 shipped on the 2.x branch',
      '// #51575 landed on the 22.x line at 22.3.0',
      '// landed #999 from nodejs/node',
      '// merged #777 from Node v20.11.0',
      '// cherry-picked #777 from Node v20.11.0',
      '// see #123 for context',
    ].join('\n')

    const hits = scanPrProcessComments(source)
    assert.deepEqual(
      hits.map(h => h.lineNumber),
      [1, 2, 6],
    )
  })

  it('exempts benign steps, bare domain words, license headers, empty comments, and suppressed lines', () => {
    const source = [
      '//',
      '// Copyright 2026 Example Corp, resolves #12',
      '// SPDX-License-Identifier: MIT',
      '// Step 1 of the migration validates schemas',
      '// Step 1: add the header',
      '// side quest reward table',
      '// fixed in 26',
      '// Flag added in Node 9.6.0 (#14253)',
      '// resolves #99 // oxlint-disable-line vowen/no-pr-process-comment',
      '# resolves #88 # zizmor: allow',
    ].join('\n')

    assert.deepEqual(scanPrProcessComments(source), [])
  })
})
