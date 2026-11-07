/*
 * @file The redundancy half of the context-cost measurement: CLAUDE.md bullets
 *   whose own text restates the topic doc they link.
 *
 *   A bullet is meant to say WHAT in one line and point at WHERE. A bullet that
 *   repeats its doc pays for the same sentence twice - once in the always-
 *   loaded project doc of every session in every member repo, once in the page
 *   an agent opens only when it needs the detail. That duplication is the
 *   optimization target `context-cost.mts` reports, so the detector lives here
 *   beside the other inventory helpers rather than inside the entry script.
 *
 *   Everything here is CANDIDATE generation for a human to judge. The two
 *   signals are cut narrow on purpose: a detector that flags a third of the
 *   file tells a reader nothing.
 */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export interface RedundancyCandidate {
  readonly bulletBytes: number
  readonly doc: string
  readonly line: number
  readonly signal: 'restated-clause' | 'shared-phrase'
  readonly text: string
}

/**
 * Words carried by so many bullets that their presence in a doc says nothing
 * about whether the bullet was restated there.
 */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'about',
  'after',
  'also',
  'another',
  'because',
  'been',
  'before',
  'being',
  'both',
  'each',
  'else',
  'ever',
  'every',
  'from',
  'have',
  'into',
  'into',
  'more',
  'most',
  'much',
  'must',
  'never',
  'only',
  'other',
  'over',
  'same',
  'should',
  'some',
  'such',
  'than',
  'that',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'under',
  'until',
  'when',
  'where',
  'which',
  'while',
  'with',
  'would',
  'your',
])

/**
 * The comparable words in a piece of markdown: lowercase, punctuation dropped,
 * short and structural words dropped. Order is preserved, because a shared
 * PHRASE is the strongest redundancy signal and a phrase needs order.
 */
export function contentWords(markdown: string): string[] {
  const words: string[] = []
  const raw = markdown
    .toLowerCase()
    .replace(/\]\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const word = raw[i]!
    if (word.length >= 4 && !STOP_WORDS.has(word)) {
      words.push(word)
    }
  }
  return words
}

/**
 * Shared content words, in order, that make a bullet a `shared-phrase`
 * candidate on their own. A run this long is a sentence, not a term of art.
 */
export const SHARED_PHRASE_WORDS = 8

/**
 * Shared content words, in order, that make a bullet a `restated-clause`
 * candidate WHEN the doc also carries nearly the bullet's whole vocabulary.
 * Six alone is a shared clause and fires on a third of the file; six with the
 * vocabulary behind it is the bullet said twice.
 */
export const RESTATED_CLAUSE_WORDS = 6

/**
 * A bullet short enough to already be a pointer is never a candidate, however
 * its words overlap: there is nothing left in it to move.
 */
export const POINTER_BULLET_BYTES = 100

/**
 * The fraction of a bullet's distinct words the doc must already carry for the
 * shorter run to count. Coverage ALONE is not a signal - a topic doc shares its
 * bullet's vocabulary by construction, and at this threshold coverage on its
 * own flags nearly half the file.
 */
export const VOCABULARY_COVERAGE = 0.9

/**
 * The longest run of content words the bullet and the doc share in the same
 * order. The measure the two signals are cut from: a long run is the bullet's
 * own sentence living in the doc as well.
 */
export function longestSharedRun(
  bulletWords: readonly string[],
  docWords: readonly string[],
): number {
  const width = docWords.length
  let previous: number[] = Array.from({ length: width }, () => 0)
  let longest = 0
  for (let i = 0, { length } = bulletWords; i < length; i += 1) {
    const current: number[] = Array.from({ length: width }, () => 0)
    const word = bulletWords[i]!
    for (let j = 0; j < width; j += 1) {
      if (docWords[j] !== word) {
        continue
      }
      const run = j === 0 ? 1 : previous[j - 1]! + 1
      current[j] = run
      if (run > longest) {
        longest = run
      }
    }
    previous = current
  }
  return longest
}

export function vocabularyCoverage(
  bulletWords: readonly string[],
  docWords: readonly string[],
): number {
  const distinct = new Set(bulletWords)
  if (distinct.size === 0) {
    return 0
  }
  const inDoc = new Set(docWords)
  let covered = 0
  for (const word of distinct) {
    if (inDoc.has(word)) {
      covered += 1
    }
  }
  return covered / distinct.size
}

export interface ClaudeMdBullet {
  readonly docs: readonly string[]
  readonly line: number
  readonly text: string
}

const DOC_LINK_RE = /\]\((docs\/[^)]+\.md)\)/g

/**
 * Every `- ` bullet in a CLAUDE.md that links at least one topic doc, with the
 * doc paths it links. A bullet linking nothing has no doc to restate.
 */
export function parseClaudeMdBullets(text: string): ClaudeMdBullet[] {
  const bullets: ClaudeMdBullet[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line.startsWith('- ')) {
      continue
    }
    const docs: string[] = []
    DOC_LINK_RE.lastIndex = 0
    let match = DOC_LINK_RE.exec(line)
    while (match !== null) {
      docs.push(normalizePath(match[1]!))
      match = DOC_LINK_RE.exec(line)
    }
    if (docs.length > 0) {
      bullets.push({ docs, line: i + 1, text: line })
    }
  }
  return bullets
}

/**
 * Bullets whose own text already says what the doc they link says.
 *
 * Two signals, both cut from the same measure and both narrow on purpose.
 * `shared-phrase` is a run of {@link SHARED_PHRASE_WORDS} content words
 * appearing in the doc in the same order - the bullet's sentence living in two
 * places. `restated-clause` is the shorter {@link RESTATED_CLAUSE_WORDS} run
 * backed by the doc carrying {@link VOCABULARY_COVERAGE} of the bullet's whole
 * vocabulary. Neither is a verdict: the output is a list for a human to judge.
 */
export function findRedundantBullets(
  claudeMd: string,
  readDoc: (rel: string) => string | undefined,
): RedundancyCandidate[] {
  const candidates: RedundancyCandidate[] = []
  const bullets = parseClaudeMdBullets(claudeMd)
  for (let i = 0, { length } = bullets; i < length; i += 1) {
    const bullet = bullets[i]!
    const bulletBytes = Buffer.byteLength(bullet.text, 'utf8')
    if (bulletBytes < POINTER_BULLET_BYTES) {
      continue
    }
    const bulletWords = contentWords(bullet.text)
    for (let j = 0, count = bullet.docs.length; j < count; j += 1) {
      const doc = bullet.docs[j]!
      const body = readDoc(doc)
      if (body === undefined) {
        continue
      }
      const docWords = contentWords(body)
      const run = longestSharedRun(bulletWords, docWords)
      let signal: RedundancyCandidate['signal'] | undefined
      if (run >= SHARED_PHRASE_WORDS) {
        signal = 'shared-phrase'
      } else if (
        run >= RESTATED_CLAUSE_WORDS &&
        vocabularyCoverage(bulletWords, docWords) >= VOCABULARY_COVERAGE
      ) {
        signal = 'restated-clause'
      }
      if (signal !== undefined) {
        candidates.push({
          bulletBytes,
          doc,
          line: bullet.line,
          signal,
          text: bullet.text,
        })
        break
      }
    }
  }
  return candidates
}
