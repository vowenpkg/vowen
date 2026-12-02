/**
 * @file Pure Flesch-Kincaid readability measurement for Markdown prose.
 *   Kept free of top-level await and filesystem I/O so CJS package builds
 *   can bundle it cleanly.
 */

export interface ReadabilityMetrics {
  readonly words: number
  readonly sentences: number
  readonly syllables: number
  readonly gradeLevel: number
  readonly longestSentenceWords: number
}

function countSyllables(rawWord: string): number {
  const word = rawWord.toLowerCase().replace(/[^a-z]/gu, '')
  if (!word) {
    return 0
  }
  if (word.length <= 3) {
    return 1
  }
  const stripped = word
    .replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/u, '')
    .replace(/^y/u, '')
  const groups = stripped.match(/[aeiouy]{1,2}/gu)
  return Math.max(1, groups ? groups.length : 1)
}

function stripNonProseLines(markdown: string): string[] {
  const lines = markdown.split('\n')
  const proseLines: string[] = []
  let inFence = false

  for (const raw of lines) {
    const trimmed = raw.trim()
    if (/^(?:```|~~~)/u.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('|') ||
      trimmed.startsWith('<!--') ||
      trimmed.startsWith('<details') ||
      trimmed.startsWith('</details') ||
      trimmed.startsWith('<summary') ||
      trimmed.startsWith('</summary') ||
      /^[-*_]{3,}$/u.test(trimmed)
    ) {
      continue
    }
    proseLines.push(raw)
  }
  return proseLines
}

function cleanProseLine(line: string): string {
  return line
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/u, '')
    .replace(/^\s*>\s*/u, '')
    .replace(/`[^`]*`/gu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/\S+/gu, ' ')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/[*_~]/gu, '')
    .trim()
}

export function measureReadability(markdown: string): ReadabilityMetrics {
  const cleanedLines = stripNonProseLines(markdown)
    .map(cleanProseLine)
    .filter(Boolean)
  const sentences: string[] = []

  for (const line of cleanedLines) {
    const parts = line
      .split(/(?<=[.!?])\s+/u)
      .map(part => part.trim())
      .filter(Boolean)
    for (const part of parts) {
      const wordsInPart = part.match(/[A-Za-z]+(?:'[A-Za-z]+)?/gu)
      if (wordsInPart && wordsInPart.length >= 3) {
        sentences.push(part)
      }
    }
  }

  let totalWords = 0
  let totalSyllables = 0
  let longestSentenceWords = 0

  for (const sentence of sentences) {
    const words = sentence.match(/[A-Za-z]+(?:'[A-Za-z]+)?/gu) ?? []
    totalWords += words.length
    if (words.length > longestSentenceWords) {
      longestSentenceWords = words.length
    }
    for (const word of words) {
      totalSyllables += countSyllables(word)
    }
  }

  if (totalWords === 0 || sentences.length === 0) {
    return {
      words: 0,
      sentences: 0,
      syllables: 0,
      gradeLevel: 0,
      longestSentenceWords: 0,
    }
  }

  const gradeLevel =
    0.39 * (totalWords / sentences.length) +
    11.8 * (totalSyllables / totalWords) -
    15.59

  return {
    words: totalWords,
    sentences: sentences.length,
    syllables: totalSyllables,
    gradeLevel: Number(gradeLevel.toFixed(2)),
    longestSentenceWords,
  }
}
