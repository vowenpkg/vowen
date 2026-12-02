/**
 * @file `commentLineSet` — the 1-based line numbers a source's comments cover.
 *   Scanning guards and checks call it to excuse a text match that lands on
 *   commented-out code or comment prose: a rule whose own file spells the
 *   banned form in its doc comment must not flag itself. JS-family files
 *   only — parse via the shared oxc walker, so string literals that merely
 *   look like comment markers never confuse the span.
 */

import { walkComments } from './comments.mts'
import { offsetToLineCol } from './core.mts'

export function commentLineSet(source: string): ReadonlySet<number> {
  const lines = new Set<number>()
  for (const site of walkComments(source, { comments: true })) {
    const start = offsetToLineCol(source, site.start).line
    const end = offsetToLineCol(source, Math.max(site.start, site.end - 1)).line
    for (let line = start; line <= end; line += 1) {
      lines.add(line)
    }
  }
  return lines
}
