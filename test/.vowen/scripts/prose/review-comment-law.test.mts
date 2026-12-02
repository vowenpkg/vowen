import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_INLINE_PROSE_WORDS } from '../../../../.vowen/scripts/prose/profiles.mts'
import {
  CLEAN_BILL_INLINE_MAX_SENTENCES,
  CLEAN_BILL_INLINE_MAX_WORDS,
  CLEAN_BILL_INTRO_CHARS,
  CLEAN_BILL_PHRASES,
  DENSITY_TOLERANCE_POINTS,
  MAX_INLINE_PROSE_SENTENCES,
  MAX_SUMMARY_INTRO_CHARS,
  MAX_SUMMARY_INTRO_SENTENCES,
  MIN_NAMEABLE_LITERAL_DIGITS,
  REVIEW_COMMENT_LAW,
  REVIEW_COMMENT_LAW_PROMPT,
  bareLiterals,
  commentDensity,
  foldLede,
  hasMarkdownTable,
  inlineBrevitySmell,
  isCleanBillOfHealth,
  leadProse,
  proseSentenceCount,
  reviewCommentSmells,
  suggestionBlocks,
  summaryIntroSmell,
} from '../../../../.vowen/scripts/prose/review-comment-law.mts'

function repeatWords(count: number, word = 'word'): string {
  return Array.from({ length: count }, () => word).join(' ')
}

test('REVIEW_COMMENT_LAW and REVIEW_COMMENT_LAW_PROMPT expose frozen rules and constants', () => {
  assert.equal(MAX_INLINE_PROSE_SENTENCES, 4)
  assert.equal(DENSITY_TOLERANCE_POINTS, 10)
  assert.equal(MIN_NAMEABLE_LITERAL_DIGITS, 2)
  assert.equal(MAX_SUMMARY_INTRO_CHARS, 500)
  assert.equal(MAX_SUMMARY_INTRO_SENTENCES, 2)
  assert.equal(CLEAN_BILL_INTRO_CHARS, 250)
  assert.equal(CLEAN_BILL_INLINE_MAX_WORDS, 30)
  assert.equal(CLEAN_BILL_INLINE_MAX_SENTENCES, 2)
  assert.equal(CLEAN_BILL_PHRASES.includes('looks good'), true)

  assert.equal(Object.isFrozen(REVIEW_COMMENT_LAW), true)
  assert.equal(REVIEW_COMMENT_LAW.length, 12)
  for (const entry of REVIEW_COMMENT_LAW) {
    assert.equal(Object.isFrozen(entry), true)
    assert.equal(REVIEW_COMMENT_LAW_PROMPT.includes(`- ${entry.rule}`), true)
  }
  assert.equal(
    REVIEW_COMMENT_LAW_PROMPT.startsWith(
      'Review-comment law, inline AND top-level (verbatim, non-negotiable):',
    ),
    true,
  )
})

test('suggestionBlocks extracts 3-tick and 4-tick suggestion fences in order', () => {
  assert.deepEqual(suggestionBlocks('No blocks here.'), [])

  const body = [
    'Use a guard.',
    '```ts',
    'const ignored = 1',
    '```',
    '```suggestion',
    'const x = 1',
    '```',
    '````suggestion',
    '```md',
    'nested',
    '```',
    '````',
    '```suggestion',
    '```',
  ].join('\n')

  assert.deepEqual(suggestionBlocks(body), [
    'const x = 1',
    '```md\nnested\n```',
    '',
  ])
})

test('leadProse returns trimmed text before the first suggestion fence', () => {
  assert.equal(leadProse('  Just prose.  '), 'Just prose.')
  assert.equal(
    leadProse('  Lead sentence.\n\n```suggestion\nfix()\n```'),
    'Lead sentence.',
  )
  assert.equal(leadProse('```suggestion\nfix()\n```'), '')
})

test('proseSentenceCount ignores dots inside inline code spans', () => {
  assert.equal(proseSentenceCount(''), 0)
  assert.equal(
    proseSentenceCount('Return `res.status(404)` here. Keep it concise!'),
    2,
  )
  assert.equal(proseSentenceCount('Single sentence without punctuation'), 1)
})

test('commentDensity computes rounded percentage of comment lines over non-blank lines', () => {
  assert.equal(commentDensity('   \n\n  '), 0)

  const code = [
    '// line comment',
    '# hash comment',
    '-- sql comment',
    '/* block start',
    ' * doc line',
    '',
    'const a = 1',
    'const b = 2',
    'const c = 3',
    'const d = 4',
    'const e = 5',
  ].join('\n')

  // 5 comment lines out of 10 non-blank lines -> 50%
  assert.equal(commentDensity(code), 50)
})

test('bareLiterals finds multi-digit bare literals while skipping comments, definitions, and qualified numbers', () => {
  const code = [
    '// ignore 123 in comment',
    'const TIMEOUT_MS = 5000',
    'export let MAX_RETRIES = 12',
    'LIMIT: 99',
    'const ignored = MAX_20 + 1.25 + $10 + v20 + -15',
    'const unit = "10px 50% a/12"',
    'if (attempts > 3 && delay > 250) {',
    '  retry(250, 42)',
    '}',
  ].join('\n')

  assert.deepEqual(bareLiterals(code), ['250', '42'])
})

test('foldLede, isCleanBillOfHealth, and hasMarkdownTable detect folds, verdicts, and tables', () => {
  assert.equal(foldLede('  Body without fold.  '), 'Body without fold.')
  assert.equal(
    foldLede('  Lede line.\n<Details>\n<summary>More</summary>\n</Details>'),
    'Lede line.',
  )

  assert.equal(isCleanBillOfHealth('Everything Looks Good overall.'), true)
  assert.equal(isCleanBillOfHealth('No findings in this diff.'), true)
  assert.equal(
    isCleanBillOfHealth('Null pointer dereference on line 8.'),
    false,
  )

  assert.equal(hasMarkdownTable('No table here.'), false)
  assert.equal(hasMarkdownTable('| File | Status |\n| --- | --- |'), true)
})

test('inlineBrevitySmell enforces normal and clean-bill caps and respects folds and code fences', () => {
  assert.equal(inlineBrevitySmell(''), undefined)
  assert.equal(inlineBrevitySmell('<details>All folded</details>'), undefined)
  assert.equal(
    inlineBrevitySmell('```ts\nconst x = 1\n```\n```suggestion\nfix()\n```'),
    undefined,
  )

  assert.equal(
    inlineBrevitySmell('Use `helper()` here.\n```suggestion\nhelper()\n```'),
    undefined,
  )

  const overWords = repeatWords(MAX_INLINE_PROSE_WORDS + 1)
  assert.deepEqual(inlineBrevitySmell(overWords), {
    detail: `Trim to ${MAX_INLINE_PROSE_WORDS} words and let the suggestion carry the rest.`,
    rule: 'terse-prose',
    where: `${MAX_INLINE_PROSE_WORDS + 1} words of lead prose`,
  })

  const overSentences = 'One. Two. Three. Four. Five.'
  assert.deepEqual(inlineBrevitySmell(overSentences), {
    detail: `Split or cut: ${MAX_INLINE_PROSE_SENTENCES} sentences is the ceiling before a comment reads as a paragraph.`,
    rule: 'terse-prose',
    where: '5 sentences of lead prose',
  })

  const cleanBillWords = `Looks good. ${repeatWords(CLEAN_BILL_INLINE_MAX_WORDS)}`
  assert.deepEqual(inlineBrevitySmell(cleanBillWords), {
    detail: `Trim to ${CLEAN_BILL_INLINE_MAX_WORDS} words and let the suggestion carry the rest.`,
    rule: 'clean-bill-of-health',
    where: `${CLEAN_BILL_INLINE_MAX_WORDS + 2} words of lead prose`,
  })

  const cleanBillSentences = 'Looks good. First note. Second note.'
  assert.deepEqual(inlineBrevitySmell(cleanBillSentences), {
    detail: `Split or cut: ${CLEAN_BILL_INLINE_MAX_SENTENCES} sentences is the ceiling before a comment reads as a paragraph.`,
    rule: 'clean-bill-of-health',
    where: '3 sentences of lead prose',
  })

  assert.equal(
    inlineBrevitySmell(
      `Looks good. Short note.\n<details>\n${repeatWords(80)}\n</details>`,
    ),
    undefined,
  )
})

test('summaryIntroSmell checks character limit, sentence limit, clean-bill cap, and tables', () => {
  assert.equal(summaryIntroSmell(''), undefined)
  assert.equal(summaryIntroSmell('# Findings\n\nLong body.'), undefined)
  assert.equal(summaryIntroSmell('```ts\n| a | b |\n```'), undefined)

  assert.equal(
    summaryIntroSmell(
      'Approved with one minor follow-up. See details below.\n\n## Findings\n- Detail',
    ),
    undefined,
  )

  const longIntro = 'a'.repeat(MAX_SUMMARY_INTRO_CHARS + 1)
  assert.deepEqual(summaryIntroSmell(longIntro), {
    detail: `Trim the intro to ${MAX_SUMMARY_INTRO_CHARS} characters. Keep findings and impact visible under headings; fold only supplemental evidence.`,
    rule: 'brief-summary-intro',
    where: `${MAX_SUMMARY_INTRO_CHARS + 1}-character intro`,
  })

  const longCleanBillIntro = `Looks good overall. ${'b'.repeat(CLEAN_BILL_INTRO_CHARS)}`
  assert.deepEqual(summaryIntroSmell(longCleanBillIntro), {
    detail: `Trim the intro to ${CLEAN_BILL_INTRO_CHARS} characters. Keep findings and impact visible under headings; fold only supplemental evidence.`,
    rule: 'clean-bill-of-health',
    where: `${longCleanBillIntro.length}-character intro`,
  })

  assert.deepEqual(summaryIntroSmell('One. Two. Three.'), {
    detail: `Trim the intro to ${MAX_SUMMARY_INTRO_SENTENCES} sentences. Keep findings visible under headings; fold only supplemental evidence.`,
    rule: 'brief-summary-intro',
    where: '3-sentence intro',
  })

  assert.deepEqual(
    summaryIntroSmell('Intro line.\n\n| Check | Result |\n| --- | --- |'),
    {
      detail:
        'Move the table under <details> - a table is evidence, not the one-line intro.',
      rule: 'brief-summary-intro',
      where: 'markdown table in the intro',
    },
  )

  assert.equal(
    summaryIntroSmell('Intro line.\n<details>\n| Check | Result |\n</details>'),
    undefined,
  )
})

test('reviewCommentSmells combines brevity, role words, suggestion labels, and bare literals', () => {
  const clean = [
    'Use the named constant from `config.mts`.',
    '```suggestion',
    'const TIMEOUT_MS = 500',
    'return wait(TIMEOUT_MS)',
    '```',
  ].join('\n')
  assert.deepEqual(reviewCommentSmells(clean), [])

  const noisyWithoutSuggestion = [
    'Update the runbook and that spec before merging.',
    'One. Two. Three. Four.',
    'Suggestion 💡: rename it later.',
  ].join(' ')
  assert.deepEqual(reviewCommentSmells(noisyWithoutSuggestion), [
    {
      detail: `Split or cut: ${MAX_INLINE_PROSE_SENTENCES} sentences is the ceiling before a comment reads as a paragraph.`,
      rule: 'terse-prose',
      where: '6 sentences of lead prose',
    },
    {
      detail:
        'Name the file instead, so the reader does not have to ask which one.',
      rule: 'name-the-file',
      where: 'the runbook',
    },
    {
      detail:
        'Name the file instead, so the reader does not have to ask which one.',
      rule: 'name-the-file',
      where: 'that spec',
    },
    {
      detail:
        'On GitHub, ship the fix as a ```suggestion block instead. Keep the label only if the fix spans files or needs judgement.',
      rule: 'prefer-native-suggestion',
      where: 'Suggestion label with no suggestion block',
    },
  ])

  const withLiteralsAndLabel = [
    'Fix idea: apply the fallback.',
    '```suggestion',
    'const RETRY_DELAY = 200',
    '```',
    '```suggestion',
    'sleep(1500)',
    '```',
  ].join('\n')
  assert.deepEqual(reviewCommentSmells(withLiteralsAndLabel), [
    {
      detail:
        "Name these as constants, or say why the file's convention keeps them literal: 1500.",
      rule: 'name-the-constant',
      where: 'suggestion 2',
    },
  ])
})
