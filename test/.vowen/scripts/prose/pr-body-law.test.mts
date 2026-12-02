import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  GENERIC_SUMMARY_LABELS,
  MIN_CLAIM_WORDS,
  MIN_PARALLEL_ITEMS,
  MIN_STATUS_BLOCKS,
  MIN_STATUS_LABELS,
  PR_BODY_LAW,
  PR_BODY_LAW_PROMPT,
  firstContentLine,
  isGenericSummary,
  parallelItemRuns,
  parallelItemShape,
  prBodyFolds,
  prBodySmells,
  proseBlocks,
  summaryClaim,
  summaryPlainText,
} from '../../../../.vowen/scripts/prose/pr-body-law.mts'

describe('PR_BODY_LAW constants', () => {
  it('exposes frozen clauses and verbatim prompt block', () => {
    assert.equal(Object.isFrozen(PR_BODY_LAW), true)
    assert.deepEqual(
      PR_BODY_LAW.map(entry => entry.id),
      [
        'informative-summary',
        'takeaway-first',
        'table-over-parallel-items',
        'labeled-status-lines',
      ],
    )
    assert.equal(GENERIC_SUMMARY_LABELS.has('what changed'), true)
    assert.equal(MIN_CLAIM_WORDS, 3)
    assert.equal(MIN_PARALLEL_ITEMS, 3)
    assert.equal(MIN_STATUS_BLOCKS, 3)
    assert.equal(MIN_STATUS_LABELS, 2)
    assert.match(
      PR_BODY_LAW_PROMPT,
      /^PR-body law for every `<details>` fold \(verbatim, non-negotiable\):/m,
    )
    for (const entry of PR_BODY_LAW) {
      assert.equal(PR_BODY_LAW_PROMPT.includes(`- ${entry.rule}`), true)
    }
  })
})

describe('summary helpers', () => {
  it('extracts firstContentLine across blank lines and CRLF', () => {
    assert.equal(firstContentLine(''), '')
    assert.equal(firstContentLine('   \n\t\r\n  '), '')
    assert.equal(
      firstContentLine('\n\r\n  Takeaway here.   \r\nNext'),
      '  Takeaway here.',
    )
  })

  it('strips HTML tags, emphasis, and code ticks in summaryPlainText', () => {
    assert.equal(
      summaryPlainText('<b>**The change**</b> - `one` _home_   per case'),
      'The change - one home per case',
    )
  })

  it('extracts summaryClaim across supported separators', () => {
    assert.equal(
      summaryClaim('The change - one home per case'),
      'one home per case',
    )
    assert.equal(
      summaryClaim('The change — one home per case'),
      'one home per case',
    )
    assert.equal(
      summaryClaim('The change – one home per case'),
      'one home per case',
    )
    assert.equal(
      summaryClaim('The change: one home per case'),
      'one home per case',
    )
    assert.equal(summaryClaim('The change'), '')
  })

  it('classifies generic vs informative summaries', () => {
    assert.equal(isGenericSummary(''), true)
    assert.equal(isGenericSummary('<b></b>   '), true)
    assert.equal(isGenericSummary('What changed'), true)
    assert.equal(isGenericSummary('What changed - fix'), true)
    assert.equal(isGenericSummary('Just a label'), true)
    assert.equal(isGenericSummary('**The change** - one home per case'), false)
    assert.equal(isGenericSummary('Summary of the whole change - done'), false)
  })
})

describe('parallel items and prose blocks', () => {
  it('collects list runs, preserves loose lists, and skips fenced blocks', () => {
    const md = [
      'Intro paragraph.',
      '```md',
      '- ignored inside backtick fence',
      '- still ignored',
      '```',
      '',
      '- **Alpha** - first',
      '',
      '* **Beta** - second',
      '+ **Gamma** - third',
      '',
      '',
      '1. `one` item',
      '2) `two` item',
      '~~~',
      '- ignored inside tilde fence',
      '~~~',
      '3. `three` item',
    ].join('\n')

    assert.deepEqual(parallelItemRuns(md), [
      ['**Alpha** - first', '**Beta** - second', '**Gamma** - third'],
      ['`one` item', '`two` item', '`three` item'],
    ])
    assert.deepEqual(parallelItemRuns('No lists here.'), [])
  })

  it('classifies bold, code, term, and prose item shapes', () => {
    assert.equal(parallelItemShape('**Ran** everything'), 'bold')
    assert.equal(parallelItemShape('`FOO` controls bar'), 'code')
    assert.equal(
      parallelItemShape('no-fork-guard - blocks a live edit'),
      'term',
    )
    assert.equal(parallelItemShape('timeout: 15s'), 'term')
    assert.equal(parallelItemShape('Plain sentence about behavior'), 'prose')
  })

  it('splits proseBlocks and drops fences, headings, lists, and tables', () => {
    const md = [
      '',
      '# Heading',
      '',
      '**Ran:** unit tests',
      '',
      '- list item',
      '',
      '| col | val |',
      '| --- | --- |',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      'Closing paragraph.',
      '',
    ].join('\n')

    assert.deepEqual(proseBlocks(''), [])
    assert.deepEqual(proseBlocks('  \n\n  '), [])
    assert.deepEqual(proseBlocks(md), [
      '**Ran:** unit tests',
      'Closing paragraph.',
    ])
  })
})

describe('prBodyFolds and prBodySmells', () => {
  it('parses folds with and without summary tags in document order', () => {
    const body = [
      '<details open>',
      '<summary class="x">**First** - specific finding here</summary>',
      '',
      'Takeaway sentence.',
      '</details>',
      '<details>',
      'Unlabeled fold body.',
      '</details>',
    ].join('\n')

    assert.deepEqual(prBodyFolds(body), [
      {
        body: 'Takeaway sentence.',
        summary: '**First** - specific finding here',
      },
      {
        body: 'Unlabeled fold body.',
        summary: '',
      },
    ])
  })

  it('returns no smells for compliant folds', () => {
    const compliant = [
      '<details>',
      '<summary>**Verification** - all unit checks pass after final edit</summary>',
      '',
      'All targeted suites ran cleanly in isolation.',
      '',
      '**Ran:** unit coverage across all four files.',
      '',
      '**Did not run:** integration suite outside batch.',
      '',
      '**CI is unaffected:** no shared harness touched.',
      '</details>',
      '<details>',
      '<summary>**Variables** - three prose bullets stay prose</summary>',
      '',
      'Prose bullets below do not form a term table.',
      '',
      '- First prose sentence about the change.',
      '- Second prose sentence about the change.',
      '- Third prose sentence about the change.',
      '</details>',
    ].join('\n')

    assert.deepEqual(prBodySmells(compliant), [])
  })

  it('detects all four smell rules and falls back to fold index when summary is missing', () => {
    const smelly = [
      '<details>',
      '- opens on a list item',
      '- `BETA` second item',
      '- `GAMMA` third item',
      '</details>',
      '<details>',
      '<summary>**Testing** - ran checks across the module</summary>',
      '',
      'First unlabeled paragraph.',
      '',
      '**Ran** one labeled block only.',
      '',
      'Third unlabeled paragraph.',
      '</details>',
      '<details>',
      '<summary>**The change** - exported three env keys</summary>',
      '',
      'Three keys regulate timeout and retries.',
      '',
      '- `KEY_A` sets timeout',
      '- `KEY_B` sets retries',
      '- `KEY_C` sets backoff',
      '</details>',
      '<details>',
      '<summary>**Contested** - three unlabeled paragraphs without status verb</summary>',
      '',
      'First paragraph.',
      '',
      'Second paragraph.',
      '',
      'Third paragraph.',
      '</details>',
    ].join('\n')

    const smells = prBodySmells(smelly)
    assert.deepEqual(
      smells.map(smell => ({ rule: smell.rule, where: smell.where })),
      [
        { rule: 'informative-summary', where: 'fold 1' },
        { rule: 'takeaway-first', where: 'fold 1' },
        {
          rule: 'labeled-status-lines',
          where: 'Testing - ran checks across the module',
        },
        {
          rule: 'table-over-parallel-items',
          where: 'The change - exported three env keys',
        },
      ],
    )
  })
})
