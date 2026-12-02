export interface CommentViolation {
  readonly fix: string
  readonly line: number
  readonly rule: string
  readonly saw: string
  readonly wanted: string
}

export function stripCodeFences(body: string): string {
  let fence = ''
  return body
    .split(/\r?\n/)
    .map(line => {
      const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
      if (match) {
        if (!fence) {
          fence = match[1]!
        } else if (
          match[1]![0] === fence[0] &&
          match[1]!.length >= fence.length
        ) {
          fence = ''
        }
        return ''
      }
      return fence ? '' : line
    })
    .join('\n')
}

export function lintPrReviewComment(body: string): CommentViolation[] {
  const violations: CommentViolation[] = []
  const stripped = stripCodeFences(body)
  const lines = stripped.split(/\r?\n/)
  const visible = stripped
    .replace(/<details\b[^>]*>[\s\S]*?<\/details\s*>/gi, '')
    .trim()
  if (/<details\b/i.test(stripped) && !visible) {
    violations.push({
      fix: 'Put the findings and their impact outside the optional evidence fold.',
      line: 1,
      rule: 'visible-impact',
      saw: 'the entire review is collapsed',
      wanted: 'visible findings with supplemental details',
    })
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (
      /co-authored-by:\s*claude|generated with \[?claude|🤖 generated/i.test(
        line,
      )
    ) {
      violations.push({
        fix: 'Remove the attribution.',
        line: index + 1,
        rule: 'no-ai-attribution',
        saw: 'an AI attribution marker',
        wanted: 'no attribution',
      })
    }
    for (const match of line.matchAll(
      /\b(?:finding|item)s?\s+\[?(\d+)\]?(\(#[^)]*\))?/gi,
    )) {
      if (!/^,?\s*_\(?/.test(line.slice(match.index + match[0].length))) {
        violations.push({
          fix: 'Include the finding title with the numeric reference.',
          line: index + 1,
          rule: 'titled-reference',
          saw: match[0],
          wanted: 'item N _(short title)_',
        })
      }
    }
  }
  const rawLines = body.split(/\r?\n/)
  let fence = ''
  for (let index = 0; index < rawLines.length; index += 1) {
    const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(rawLines[index]!)
    if (!match) {
      continue
    }
    if (fence) {
      if (
        match[1]![0] === fence[0] &&
        match[1]!.length >= fence.length &&
        !match[2]!.trim()
      ) {
        fence = ''
      }
      continue
    }
    fence = match[1]!
    const info = match[2]!.trim()
    if (
      /^suggest(?:ion)?\b/.test(info) &&
      !/^suggestion(?::-[0-9]+\+[0-9]+)?$/.test(info)
    ) {
      violations.push({
        fix: 'Use a suggestion fence with no language label.',
        line: index + 1,
        rule: 'native-suggestion',
        saw: info,
        wanted: 'suggestion',
      })
    }
  }
  return violations.toSorted((left, right) => left.line - right.line)
}
