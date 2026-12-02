/**
 * @file Stateless character-class and literal-end scanners for the single-pass
 *   JS/TS source lexer (`source-lexer.mts`).
 */

export function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  )
}

export function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57)
}

export function isDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

function isRegexFlag(code: number): boolean {
  return (
    code === 100 ||
    code === 103 ||
    code === 105 ||
    code === 109 ||
    code === 115 ||
    code === 117 ||
    code === 118 ||
    code === 121
  )
}

export function maskPreservingNewlines(text: string): string {
  const len = text.length
  let out = ''
  for (let i = 0; i < len; i += 1) {
    out += text.charCodeAt(i) === 10 ? '\n' : ' '
  }
  return out
}

export function scanRegexEnd(source: string, slashIndex: number): number {
  const len = source.length
  let inCharClass = false
  for (let i = slashIndex + 1; i < len; i += 1) {
    const code = source.charCodeAt(i)
    if (code === 10 || code === 13) {
      return -1
    }
    if (code === 92) {
      i += 1
      if (i >= len) {
        return -1
      }
      const esc = source.charCodeAt(i)
      if (esc === 10 || esc === 13) {
        return -1
      }
      continue
    }
    if (code === 91) {
      inCharClass = true
      continue
    }
    if (code === 93 && inCharClass) {
      inCharClass = false
      continue
    }
    if (code === 47 && !inCharClass) {
      let end = i + 1
      while (end < len && isRegexFlag(source.charCodeAt(end))) {
        end += 1
      }
      return end
    }
  }
  return -1
}

export function scanQuotedStringEnd(
  source: string,
  start: number,
  quoteCode: number,
): number {
  const len = source.length
  for (let i = start + 1; i < len; i += 1) {
    const code = source.charCodeAt(i)
    if (code === 92) {
      i += 1
      if (
        i < len &&
        source.charCodeAt(i) === 13 &&
        i + 1 < len &&
        source.charCodeAt(i + 1) === 10
      ) {
        i += 1
      }
      continue
    }
    if (code === quoteCode) {
      return i + 1
    }
    if (code === 10) {
      return i
    }
  }
  return len
}
