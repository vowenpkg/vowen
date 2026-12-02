/*
 * @file Enforce the canonical vowen README section list. Fires only on the
 *   repo-root `README.md` (skipped for nested READMEs under `packages/`,
 *   `docs/`, `.claude/`, etc. — those are scoped docs with their own shape).
 *   Every vowen root README must contain four level-2 sections in this order:
 *
 *   1. Install
 *   2. Usage
 *   3. Development
 *   4. License The canonical skeleton lives at
 *      vowen/template/base/universal/README.md. The "why" is LEAD PROSE directly
 *      under the title and badges, never a heading (owner directive,
 *      2026-07-31) — the readme-vowen-shape-guard owns that requirement.
 *      Additional sections between/after these are allowed; reordering /
 *      missing / typo'd sections are findings. No autofix: a missing section
 *      needs content, not just a heading.
 */

import type { MarkdownlintRule } from './_shared/rule-types.mts'

import { isRootReadme } from './_shared/root-readme.mts'
import { isInsideVowen } from './_shared/vowen-self-skip.mts'

export { isRootReadme } from './_shared/root-readme.mts'

const RULE_NAME = 'socket-readme-required-sections'
// 'Why this repo exists' is deliberately NOT here (owner directive,
// 2026-07-31): the answer belongs as lead prose directly under the title and
// badges — a heading between a reader and the answer adds a step without
// adding information. The readme-vowen-shape-guard owns the lead-prose
// requirement.
const REQUIRED_SECTIONS = ['Install', 'Usage', 'Development', 'License']

const rule: MarkdownlintRule = {
  description:
    'Vowen root README must contain the canonical four sections in order',
  function(params, onError) {
    if (isInsideVowen()) {
      return
    }
    if (!isRootReadme(params.name)) {
      return
    }
    const headings = []
    for (let i = 0; i < params.lines.length; i += 1) {
      const line = params.lines[i]!
      const m = /^##\s+(.+?)\s*$/.exec(line)
      if (m) {
        headings.push({ text: m[1]!, lineNumber: i + 1 })
      }
    }
    let cursor = 0
    for (let r = 0; r < REQUIRED_SECTIONS.length; r += 1) {
      const want = REQUIRED_SECTIONS[r]
      let found = -1
      for (let h = cursor; h < headings.length; h += 1) {
        if (headings[h]!.text === want) {
          found = h
          break
        }
      }
      if (found === -1) {
        onError({
          lineNumber: 1,
          detail: `Missing required section "## ${want}" (or it appears out of order). Canonical order: ${REQUIRED_SECTIONS.map(s => `"## ${s}"`).join(' → ')}.`,
          context: `README.md: required section "## ${want}" not found after position ${cursor}`,
        })
        return
      }
      cursor = found + 1
    }
  },
  names: [RULE_NAME, 'vowen/readme-required-sections'],
  parser: 'none',
  tags: ['socket', 'vowen', 'readme'],
}

// Markdownlint-cli2 loads custom rules via dynamic import and expects the
// default export to be the rule object.
// oxlint-disable-next-line vowen/no-default-export -- markdownlint-cli2 loads
export default rule
