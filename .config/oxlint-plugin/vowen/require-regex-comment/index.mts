/*
 * @file Require an explanatory comment near every non-trivial regex literal. A
 *   regex is dense, write-once-read-never syntax — the next reader (often a
 *   junior, per the CLAUDE.md comment rule) shouldn't have to mentally execute
 *   `/(?:[\s,{]|^)model\s*[:,}]/` to learn it matches a `model` property KEY.
 *   This rule flags a regex literal that has NO nearby comment, so the author
 *   or the AI-fix step, writes a breakdown.
 *
 *   THE FIX IS A COMMENT, NEVER A REWRITE. Satisfy this rule by adding a
 *   part-by-part breakdown above the literal. Do NOT restructure the pattern
 *   to make it "self-documenting": splitting it into an array of named
 *   fragments joined with `new RegExp(parts.join('|'))` trades a readable
 *   literal for string-escaping hazards and a pattern no reader can see whole,
 *   and it does not satisfy this rule anyway - the rule wants the breakdown,
 *   not a different shape. Same for a `String.raw` fragment table. Keep the
 *   literal; explain it. Prefer `//` line comments over a JSDoc block for a
 *   column-aligned breakdown: oxfmt rewraps JSDoc prose and collapses the
 *   alignment. "Nearby comment" = a `//` or block
 *   comment on the SAME line, trailing or leading, OR anywhere in the
 *   contiguous lead-in block above the regex — the comments-before-the-code
 *   plus the statement's own continuation/opener lines (`= ( [ { : , …`). That
 *   span is oxfmt-stable: the formatter reflows a regex onto its own line and
 *   nudges the comment up past a `regex:` key or `=` opener, and the rule still
 *   sees it. The walk stops at the first real prior-code line, so a comment from
 *   an unrelated block further up is never matched. Deliberately CONSERVATIVE — only
 *   flag a GENUINELY-COMPLEX regex, one that combines two or more of the
 *   structural features that make a pattern hard to read at a glance: groups
 *   (`(…)` / `(?:…)` / `(?<n>…)`), alternations (`a|b`), lookarounds (`(?=…)` /
 *   `(?<=…)` / `(?!…)` / `(?<!…)`), backreferences (`\1` / `\k<n>`). A
 *   single-feature pattern (a lone char class `/[^\w\s]/`, a lone group
 *   `/(\d+)/`, a literal-with-escaped-dots `/gone\.js/`, `/\s+/`) reads fine
 *   and is exempt. The bar is "would a junior stall on this?" Also skipped:
 *
 *   - Test files (`*.test.mts` / `*.test.ts`): a regex in `assert.match` /
 *     `expect().toMatch` is an assertion documented by the test's own name.
 *     Escape (per-call-site, when a complex pattern is still obvious in
 *     context): add `// oxlint-disable-next-line vowen/require-regex-comment` on its own line above the regex's
 *     line. Report-only — NO deterministic autofix: a comment's CONTENT can't
 *     be mechanically derived from the pattern. The AI-fix orchestrator
 *     (`.vowen/scripts/ai-lint-fix/`) handles this rule: it reads each flagged
 *     regex and writes a part-by-part breakdown comment. See AI_HANDLED_RULES +
 *     RULE_MODEL_TIER (tier: sonnet — the model must reason about the
 *     pattern).
 */

// regjsparser is CJS (the regexpu / Babel regex parser); a STATIC import (not
// createRequire) so rolldown inlines it into the oxlint-plugin bundle — a
// bundle-only member has no regjsparser install, and an opaque runtime
// require() left the whole plugin dead there. Default-import interop (the CJS
// module.exports object) rather than a named import: Node's cjs-module-lexer
// can't statically detect `parse` on regjsparser's exports, so the named form
// throws at source-load time in the vowen. In source form it resolves from
// the rule's own package.json (`regjsparser` is a declared dependency).
import {
  suppressedRuleNames,
  SUPPRESSION_RE,
  suppressionWaives,
} from '../../../../packages/ai/catalog/hooks/vowen/shared/suppression-rules.mts'
import regjsparser from 'regjsparser'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule/types.mts'

const parseRegex = regjsparser.parse as unknown as (
  source: string,
  flags?: string | undefined,
  opts?: object | undefined,
) => RegjsNode

// Minimal shape of the regjsparser AST we walk. Node `type` is one of
// 'disjunction' | 'alternative' | 'group' | 'characterClass' | 'quantifier' |
// 'anchor' | 'value' | 'reference' | 'dot' | …; `body` holds children for the
// container kinds.
interface RegjsNode {
  type: string
  behavior?: string | undefined
  kind?: string | undefined
  name?: { value?: string | undefined } | string | undefined
  negative?: boolean | undefined
  min?: number | undefined
  max?: number | undefined
  body?: RegjsNode[] | undefined
  alternatives?: RegjsNode[] | undefined
}

const MAX_AUTOFIX_PATTERN_LEN = 120

const FLAG_LABELS: Readonly<Record<string, string>> = {
  __proto__: null,
  d: 'indices',
  g: 'global',
  i: 'case-insensitive',
  m: 'multiline',
  s: 'dotAll',
  u: 'unicode',
  v: 'unicode-sets',
  y: 'sticky',
} as unknown as Readonly<Record<string, string>>

function describeGroupBehavior(node: RegjsNode): string {
  switch (node.behavior) {
    case 'ignore':
      return 'non-capturing group'
    case 'lookahead':
      return 'positive lookahead'
    case 'negativeLookahead':
      return 'negative lookahead'
    case 'lookbehind':
      return 'positive lookbehind'
    case 'negativeLookbehind':
      return 'negative lookbehind'
    default: {
      const groupName =
        typeof node.name === 'string' ? node.name : node.name?.value
      return groupName ? `named group ${groupName}` : 'capturing group'
    }
  }
}

function describeRegexPart(node: RegjsNode): string | undefined {
  switch (node.type) {
    case 'anchor':
      return node.kind === 'start'
        ? 'start anchor'
        : node.kind === 'end'
          ? 'end anchor'
          : 'boundary anchor'
    case 'characterClass':
      return node.negative ? 'negated character class' : 'character class'
    case 'characterClassEscape':
      return 'character class escape'
    case 'disjunction': {
      const branches = childrenOf(node)
      return `${branches.length}-branch alternation`
    }
    case 'dot':
      return 'any character'
    case 'group': {
      const label = describeGroupBehavior(node)
      const kids = childrenOf(node)
      if (kids.length === 1 && kids[0]?.type === 'disjunction') {
        return `${label} with ${childrenOf(kids[0]).length}-branch alternation`
      }
      return label
    }
    case 'quantifier': {
      const inner = childrenOf(node)[0]
      const innerLabel = inner ? describeRegexPart(inner) : undefined
      return innerLabel ? `repeated ${innerLabel}` : 'quantified token'
    }
    case 'reference':
      return 'backreference'
    default:
      return undefined
  }
}

/**
 * Synthesize a concise, deterministic part-by-part breakdown comment from a
 * parsed `regjsparser` AST for standard patterns (`<= 120` chars). Returns
 * `undefined` when the pattern is too long or yields no structural parts,
 * leaving semantic prose to the AI-fix residue pass.
 */
export function synthesizeRegexComment(
  ast: RegjsNode,
  pattern: string,
  flags: string,
): string | undefined {
  if (pattern.length > MAX_AUTOFIX_PATTERN_LEN) {
    return undefined
  }
  const parts: string[] = []
  if (ast.type === 'alternative') {
    const kids = childrenOf(ast)
    for (let i = 0, { length } = kids; i < length; i += 1) {
      const desc = describeRegexPart(kids[i]!)
      if (desc) {
        parts.push(desc)
      }
    }
  } else {
    const desc = describeRegexPart(ast)
    if (desc) {
      parts.push(desc)
    }
  }
  if (parts.length === 0) {
    return undefined
  }
  const shown = parts.slice(0, 6)
  const suffix = parts.length > 6 ? `, plus ${parts.length - 6} more parts` : ''
  const flagNames: string[] = []
  for (let i = 0, { length } = flags; i < length; i += 1) {
    const label = FLAG_LABELS[flags[i]!]
    if (label) {
      flagNames.push(label)
    }
  }
  const flagText = flagNames.length > 0 ? `; flags: ${flagNames.join(', ')}` : ''
  return `Regex parts: ${shown.join(', then ')}${suffix}${flagText}.`
}

function isInsideTemplateBefore(node: AstNode, insertAt: number): boolean {
  let cur = node.parent
  while (cur) {
    if (cur.type === 'TemplateLiteral') {
      const start = cur.range?.[0] ?? cur.start
      if (typeof start === 'number' && start < insertAt) {
        return true
      }
    }
    cur = cur.parent
  }
  return false
}

function findCommentInsertPoint(
  sourceText: string,
  lines: readonly string[],
  node: AstNode,
  lineIdx: number,
): { readonly indent: string; readonly insertAt: number } | undefined {
  const nodeStart = node.range?.[0] ?? node.start
  if (typeof nodeStart !== 'number') {
    return undefined
  }
  let targetLineIdx = lineIdx
  let insertAt = sourceText.lastIndexOf('\n', nodeStart - 1) + 1
  // Hoist above immediately preceding lint directives so the inserted comment
  // never splits `// oxlint-disable-next-line <other-rule>` from its code line.
  while (
    targetLineIdx > 0 &&
    isAnyLintDirectiveLine(lines[targetLineIdx - 1] ?? '')
  ) {
    targetLineIdx -= 1
    insertAt =
      insertAt > 0 ? sourceText.lastIndexOf('\n', insertAt - 2) + 1 : 0
  }
  if (isInsideTemplateBefore(node, insertAt)) {
    return undefined
  }
  const targetLine = lines[targetLineIdx] ?? ''
  const indent = /^\s*/.exec(targetLine)?.[0] ?? ''
  return { indent, insertAt }
}

function isLineMarkered(line: string): boolean {
  return suppressionWaives(line, 'vowen/require-regex-comment')
}

/**
 * True when the line is a `oxlint-disable` directive for ANY rule.
 *
 * The lead-in walk skips these rather than stopping on them. A regex often
 * carries a marker for a different rule — a `personal-path` allowance on a
 * placeholder-token detector, say — and that line is neither an explanation
 * nor this rule's bypass. Treating it as prior code would cut the walk off
 * before the real breakdown comment sitting above it.
 */
function isAnyLintDirectiveLine(line: string): boolean {
  return suppressedRuleNames(line).length > 0
}

// Node kinds that make a disjunction BRANCH dense to read: a characterClass is
// a set, a group nests, a quantifier repeats. Deliberately NOT `anchor` (a `^` /
// `$` branch like `(?:$|/)` reads fine) and NOT `reference` (a backreference is
// caught separately, tree-wide). A branch built from `value`, literal chars,
// `dot`, and `anchor` reads at a glance — `tar|tgz`, `^\.config(?:$|/)`.
const STRUCTURAL_BRANCH_TYPES = new Set([
  'characterClass',
  'group',
  'quantifier',
])

const LOOKAROUND_BEHAVIORS = new Set([
  'lookahead',
  'lookbehind',
  'negativeLookahead',
  'negativeLookbehind',
])

function childrenOf(node: RegjsNode): RegjsNode[] {
  return node.body ?? node.alternatives ?? []
}

function isLookaround(node: RegjsNode): boolean {
  return (
    node.type === 'group' &&
    LOOKAROUND_BEHAVIORS.has(
      /* c8 ignore start - regjsparser always emits behavior on group nodes; ?? '' is a defensive fallback unreachable from real input */
      (node as { behavior?: string | undefined }).behavior ?? '',
      /* c8 ignore stop */
    )
  )
}

// Walk the subtree; true if any node is a branch-structural kind (a
// characterClass / capturing-or-grouping group / quantifier). A lookaround
// counts too — it's assertion logic a reader must decode.
function containsStructural(node: RegjsNode): boolean {
  if (STRUCTURAL_BRANCH_TYPES.has(node.type) || isLookaround(node)) {
    return true
  }
  const kids = childrenOf(node)
  for (let i = 0, { length } = kids; i < length; i += 1) {
    if (containsStructural(kids[i]!)) {
      return true
    }
  }
  return false
}

// Tally the structural signals across the whole tree.
//   - groups: capturing / non-capturing groups (NOT lookarounds).
//   - lookarounds: `(?=…)` / `(?<=…)` / `(?!…)` / `(?<!…)`.
//   - hasBackref: a `\1` / `\k<n>` reference.
//   - hasNonTrivialDisjunction: a `|` that is dense to read because EITHER a
//     branch carries a characterClass / group / quantifier / lookaround (e.g.
//     `(?:[\s,{]|^)`), OR the alternation is enclosed by a quantifier (the
//     repeat interacts with the choice — e.g. `(alpha|beta|gamma)+`). A plain
//     alternation of anchors + flat literals reads fine and is NOT non-trivial,
//     even inside a capturing group, capturing alone adds no reading load:
//     `tar|tgz`, `(?:tar|tgz)`, `(^|\/)`, the anchor-or-slash path idiom.
function analyze(node: RegjsNode): {
  groups: number
  lookarounds: number
  hasBackref: boolean
  hasNonTrivialDisjunction: boolean
} {
  let groups = 0
  let lookarounds = 0
  let hasBackref = false
  let hasNonTrivialDisjunction = false

  // Descend tracking whether we're under a quantifier — a repeated alternation
  // is worth a comment even when its branches are flat literals.
  function walk(
    n: RegjsNode,
    { underQuantifier }: { underQuantifier: boolean },
  ): void {
    let nextQuantifier = underQuantifier
    if (n.type === 'group') {
      if (isLookaround(n)) {
        lookarounds += 1
      } else {
        groups += 1
      }
    } else if (n.type === 'quantifier') {
      nextQuantifier = true
    } else if (n.type === 'reference') {
      hasBackref = true
    } else if (n.type === 'disjunction') {
      const branches = childrenOf(n)
      if (underQuantifier || branches.some(b => containsStructural(b))) {
        hasNonTrivialDisjunction = true
      }
    }
    const kids = childrenOf(n)
    for (let i = 0, { length } = kids; i < length; i += 1) {
      walk(kids[i]!, { underQuantifier: nextQuantifier })
    }
  }
  walk(node, { underQuantifier: false })
  return { groups, lookarounds, hasBackref, hasNonTrivialDisjunction }
}

// A regex needs an explanatory comment when its STRUCTURE is dense enough that
// a junior reader would stall. Decided from the parsed AST (precise), not a
// string heuristic:
//   - a non-trivial disjunction (a branch carrying a class / group / quantifier
//     / lookaround — a multi-way structural switch), OR
//   - 2+ groups (nested / sequential capture), OR
//   - 2+ lookarounds (stacked assertions, e.g. a password `(?=…)(?=…)` chain), OR
//   - a lookaround combined with a group, assertion layered on structure, OR
//   - a backreference (`\1` / `\k<n>`).
// A lone group, a lone char class, a flat-literal alternation (`tar|tgz`,
// `^\.config(?:$|/)`), or a single lone lookaround all read fine and stay
// exempt. If the pattern can't be parsed (an exotic construct regjsparser
// rejects), fall back to "not complex" — the rule never throws on user input.
function parseComplexPattern(
  pattern: string,
  flags: string,
): RegjsNode | undefined {
  let ast: RegjsNode
  try {
    ast = parseRegex(pattern, flags, { unicodePropertyEscape: true })
  } catch {
    return undefined
  }
  const { groups, lookarounds, hasBackref, hasNonTrivialDisjunction } =
    analyze(ast)
  if (
    hasNonTrivialDisjunction ||
    groups >= 2 ||
    lookarounds >= 2 ||
    (lookarounds >= 1 && groups >= 1) ||
    hasBackref
  ) {
    return ast
  }
  return undefined
}

// Test files document their regexes through the test name + assertion; a
// matcher in `assert.match` / `expect().toMatch` needs no separate comment.
function isTestFile(filename: string | undefined): boolean {
  // Matches filenames ending in `.test.ts`, `.test.mts`, `.test.cts`, `.test.tsx`, etc.
  return !!filename && /\.test\.[cm]?tsx?$/.test(filename)
}

// Does a line carry an EXPLANATORY comment? A `//` or `/* */` anywhere on it —
// but a `oxlint-disable` lint directive is NOT an explanation (it's machinery, of
// any category), so a line whose only comment is such a directive doesn't
// count. (We don't judge comment QUALITY beyond that — presence of real prose
// is the gate; the AI-fix writes a good one, and a human can too.)
function lineHasComment(line: string | undefined): boolean {
  if (!line) {
    return false
  }
  // Drop any suppression directive before looking for a real comment.
  const withoutDirective = line.replace(SUPPRESSION_RE, '')
  return (
    withoutDirective.includes('//') ||
    withoutDirective.includes('/*') ||
    withoutDirective.includes('*/')
  )
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Require an explanatory comment near every non-trivial regex literal so a junior reader understands the pattern without executing it.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      uncommented:
        'Complex regex `{{pattern}}` has no adjacent explanatory comment; add a `//` breakdown above it.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    // Test-file regexes are assertions documented by the test name — skip the
    // whole file.
    if (isTestFile(context.filename ?? context.getFilename?.())) {
      return {}
    }
    function checkLiteral(node: AstNode) {
      if (!('regex' in node)) {
        return
      }
      const pattern = node.regex.pattern
      const flags = node.regex.flags ?? ''
      const ast = parseComplexPattern(pattern, flags)
      if (!ast) {
        return
      }
      const { lines } = sourceCode
      const lineIdx = node.loc.start.line - 1
      const ownLine = lines[lineIdx] ?? ''
      if (isLineMarkered(ownLine)) {
        return
      }
      // Explained when the regex's own line carries a comment, OR when a
      // comment sits anywhere in the contiguous lead-in block above it — the
      // comments-before-the-code plus any continuation/opener lines the regex
      // value spills from. A regex often wraps onto its own line (`const x =\n
      // /re/`, `s.match(\n  /re/)`, or `regex:\n  /re/`), and the formatter
      // (oxfmt) reflows it, pushing the breakdown comment a line or two up,
      // above the `=` / `(` / `regex:` opener. Accepting the whole lead-in
      // block keeps the rule and the formatter compatible: if the explanation
      // is part of the comments before the code, that satisfies it. The walk
      // stops at the first line that is NOT a lead-in (real prior code), so a
      // comment from an unrelated block further up is never matched.
      if (lineHasComment(ownLine)) {
        return
      }
      let explained = false
      for (let i = lineIdx - 1; i >= 0; i -= 1) {
        const line = lines[i] ?? ''
        // The opt-out marker counts here too — its PREFERRED placement is a
        // marker-only line above the regex (no-malformed-bypass-marker hoists
        // trailing markers into exactly that shape).
        if (isLineMarkered(line) || lineHasComment(line)) {
          explained = true
          break
        }
        // A directive for a DIFFERENT rule is machinery, not prior code — step
        // over it so the breakdown comment above it still counts.
        if (isAnyLintDirectiveLine(line)) {
          continue
        }
        // A statement lead-in line ends with an operator/opener the regex value
        // continues from (`= ( [ { : , ? | & +`). Anything else is prior code.
        if (!/[=([{:,?|&+]\s*$/.test(line.trim())) {
          break
        }
      }
      if (explained) {
        return
      }
      const synthesized = synthesizeRegexComment(ast, pattern, flags)
      const insertPoint = synthesized
        ? findCommentInsertPoint(sourceCode.getText(), lines, node, lineIdx)
        : undefined
      context.report({
        node,
        messageId: 'uncommented',
        data: { pattern: `/${pattern}/` },
        ...(synthesized && insertPoint
          ? {
              fix(fixer: RuleFixer) {
                return fixer.insertTextBeforeRange(
                  [insertPoint.insertAt, insertPoint.insertAt],
                  `${insertPoint.indent}// ${synthesized}\n`,
                )
              },
            }
          : {}),
      })
    }

    return {
      Literal(node: AstNode<'Literal'>) {
        checkLiteral(node)
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
