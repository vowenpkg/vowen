/* oxlint-disable keel/inclusive-language -- this file IS the rule */
// This file IS the rule definition; the legacy terms are lookup-table data, not
// real usage.

/**
 * @file Per CLAUDE.md "Inclusive language" rule (full table in
 *   docs/vowen/agents.md/inclusive-language.md). Substitutions: whitelist →
 *   allowlist blacklist → denylist master → main / primary slave → replica /
 *   secondary / worker grandfathered → legacy sanity check → quick check dummy
 *   → placeholder victim → target Detects identifiers, string literals, and
 *   comments containing
 *   the legacy terms. Word-boundary matched on the literal stem so case
 *   variants `Whitelist` / `WHITELIST` / `whitelisted` all fire. Autofix:
 *
 *   - Identifiers and string literals: rewrite case-preserving (e.g. `Whitelist`
 *     → `Allowlist`, `WHITELIST` → `ALLOWLIST`, `whitelistEntry` →
 *     `allowlistEntry`).
 *   - Comments: rewrite the comment text in place, same case rules.
 *   - Multi-word terms (`sanity check`, `master branch`): only the first word is
 *     replaced; the rest is left alone (`sanity check` → `quick check`).
 *     Allowed exceptions (skipped — no report, no fix):
 *   - Third-party API field references: comment with `inclusive-language:
 *     external-api` adjacent to the line.
 *   - Vendored / fixture paths: handled at the .config/vowen/oxlintrc.json
 *     ignorePatterns level; this rule trusts the include set.
 *   - The substitution-table doc itself (docs/vowen/agents.md/
 *     inclusive-language.md) never reaches this rule — oxlint lints JS/TS
 *     sources only, not markdown.
 */

// [legacyStem, replacementStem]. The detector matches the stem
// case-insensitively and word-boundary anchored. Replacement preserves
// case shape.

import {
  buildInclusiveTermRegExp,
  REPORT_ONLY,
  SUBSTITUTIONS,
} from '../../lib/inclusive-terms.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule-types.mts'

const BYPASS_RE = /inclusive-language:\s*external-api/

// The term table lives in `lib/inclusive-terms.mts` so the filename check
// reads the same list. A copy here would drift the moment one is edited, and
// silently: this rule keeps passing while a filename carrying the same term
// sails through.
function buildDetectorRegex() {
  return buildInclusiveTermRegExp()
}

const DETECTOR_RE = buildDetectorRegex()

/**
 * Replace a single hit `match` (e.g. `Whitelist`, `WHITELIST`, `whitelisted`,
 * `whitelistEntry`) with the case-preserving form of the new stem. Returns
 * undefined when there's no autofix-able substitution (master/slave).
 */
function rewriteHit(match: string): string | undefined {
  const lower = match.toLowerCase()
  for (const [legacy, replacement] of SUBSTITUTIONS) {
    /* c8 ignore start - defensive guard; SUBSTITUTIONS table always has non-empty pairs */
    if (!legacy || !replacement) {
      continue
    }
    /* c8 ignore stop */
    if (!lower.startsWith(legacy)) {
      continue
    }
    const tail = match.slice(legacy.length)
    const original = match.slice(0, legacy.length)
    let rebuilt: string
    if (original === original.toUpperCase()) {
      rebuilt = replacement.toUpperCase()
    } else if (original[0] === original[0]!.toUpperCase()) {
      rebuilt = replacement[0]!.toUpperCase() + replacement.slice(1)
    } else {
      rebuilt = replacement
    }
    return rebuilt + tail
  }
  /* c8 ignore start - unreachable: rewriteHit is only called for stems confirmed in SUBSTITUTIONS */
  return undefined
  /* c8 ignore stop */
}

interface Hit {
  start: number
  end: number
  match: string
  stem: string
}

function findHits(text: string): Hit[] {
  const hits: Hit[] = []
  DETECTOR_RE.lastIndex = 0
  let m
  while ((m = DETECTOR_RE.exec(text)) !== null) {
    const stem = m[1]!.toLowerCase()
    hits.push({
      start: m.index,
      end: m.index + m[0].length,
      match: m[0],
      stem,
    })
  }
  return hits
}

interface InclusiveRewrite {
  // True when at least one hit had a fixable substitution, so `rebuilt` differs
  // from the input and the caller may attach an autofix.
  mutated: boolean
  rebuilt: string
}

/**
 * Splice every fixable hit into `text`, leaving report-only stems
 * (master/slave) as they were. Identifier names, string literal values, and
 * comment bodies all rebuild the same way, so all three visitors share this.
 */
function rewriteInclusiveHits(text: string, hits: Hit[]): InclusiveRewrite {
  let rebuilt = ''
  let cursor = 0
  let mutated = false
  for (let i = 0, { length } = hits; i < length; i += 1) {
    const h = hits[i]!
    rebuilt += text.slice(cursor, h.start)
    const replacement = REPORT_ONLY.has(h.stem)
      ? undefined
      : rewriteHit(h.match)
    if (replacement) {
      rebuilt += replacement
      mutated = true
    } else {
      rebuilt += h.match
    }
    cursor = h.end
  }
  rebuilt += text.slice(cursor)
  return { mutated, rebuilt }
}

/**
 * True when the identifier name is LINKAGE, not a name this file owns —
 * renaming it would break the binding: an import/export specifier, a
 * non-computed member property (`obj.whitelist` reads an external field), or a
 * non-computed object-literal key (an API/config shape). Variable, function,
 * and parameter names ARE owned here, so they still flag.
 */
function isLinkageIdentifierPosition(node: AstNode): boolean {
  const parent = node.parent
  if (!parent) {
    return false
  }
  if (
    parent.type === 'ExportSpecifier' ||
    parent.type === 'ImportDefaultSpecifier' ||
    parent.type === 'ImportNamespaceSpecifier' ||
    parent.type === 'ImportSpecifier'
  ) {
    return true
  }
  if (
    parent.type === 'MemberExpression' &&
    parent.property === node &&
    !parent.computed
  ) {
    return true
  }
  return parent.type === 'Property' && parent.key === node && !parent.computed
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use inclusive language. Replace whitelist/blacklist/master/slave/grandfathered/sanity/dummy/victim per the keel substitution table.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      legacy:
        '`{{match}}` — replace with the inclusive-language equivalent. See docs/vowen/agents.md/inclusive-language.md.',
      legacyMaster:
        '`{{match}}` - replace with `main` (branch), `primary` / `controller` (process). Manual rewrite - context decides.',
      legacySlave:
        '`{{match}}` — replace with `replica` / `worker` / `secondary` / `follower`. Manual rewrite — context decides which fits.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    function hasBypassComment(node: AstNode) {
      const before = sourceCode.getCommentsBefore(node)
      const after = sourceCode.getCommentsAfter(node)
      for (const c of [...before, ...after]) {
        if (BYPASS_RE.test(c.value)) {
          return true
        }
      }
      // Fall-back: scan the entire source line containing the node for
      // a trailing bypass comment. AST-level "after" comments stop at
      // the statement boundary, but a chained method call's string
      // literal won't see a trailing comment on the same physical line.
      const loc = node.loc
      if (loc && loc.start.line === loc.end.line) {
        const lineText = sourceCode.lines?.[loc.start.line - 1]
        if (lineText && BYPASS_RE.test(lineText)) {
          return true
        }
      }
      return false
    }

    function checkIdentifier(node: AstNode<'Identifier'>) {
      if (!node.name) {
        return
      }
      if (isLinkageIdentifierPosition(node)) {
        return
      }
      const hits = findHits(node.name)
      if (hits.length === 0) {
        return
      }
      if (hasBypassComment(node)) {
        return
      }
      // Identifiers can have multiple hits in compound names —
      // process each and merge into a single rewrite.
      const { mutated, rebuilt } = rewriteInclusiveHits(node.name, hits)

      if (!mutated) {
        // All hits are report-only (master/slave) — emit one report
        // for each.
        for (let i = 0, { length } = hits; i < length; i += 1) {
          const h = hits[i]!
          let messageId = 'legacy'
          if (h.stem === 'master') {
            messageId = 'legacyMaster'
            /* c8 ignore start - unreachable: !mutated loop only contains REPORT_ONLY (master/slave) hits; else-if false-arm never fires */
          } else if (h.stem === 'slave') {
            messageId = 'legacySlave'
          }
          /* c8 ignore stop */
          context.report({ node, messageId, data: { match: h.match } })
        }
        return
      }

      // Emit one report per hit but a single combined fix.
      const firstHit = hits[0]!
      let messageId = 'legacy'
      /* c8 ignore start - JS identifiers have no non-word chars, so master/slave cannot be a distinct first hit before a fixable term */
      if (firstHit.stem === 'master') {
        messageId = 'legacyMaster'
      } else if (firstHit.stem === 'slave') {
        messageId = 'legacySlave'
      }
      /* c8 ignore stop */
      context.report({
        node,
        messageId,
        data: { match: firstHit.match },
        fix(fixer: RuleFixer) {
          return fixer.replaceText(node, rebuilt)
        },
      })
    }

    return {
      __proto__: null,
      Identifier: checkIdentifier,

      Literal(node: AstNode<'Literal'>) {
        if (typeof node.value !== 'string') {
          return
        }
        const hits = findHits(node.value)
        if (hits.length === 0) {
          return
        }
        if (hasBypassComment(node)) {
          return
        }

        const { mutated, rebuilt } = rewriteInclusiveHits(node.value, hits)

        if (!mutated) {
          for (let i = 0, { length } = hits; i < length; i += 1) {
            const h = hits[i]!
            let messageId = 'legacy'
            if (h.stem === 'master') {
              messageId = 'legacyMaster'
              /* c8 ignore start - unreachable: !mutated loop only contains REPORT_ONLY (master/slave) hits; else-if false-arm never fires */
            } else if (h.stem === 'slave') {
              messageId = 'legacySlave'
            }
            /* c8 ignore stop */
            context.report({ node, messageId, data: { match: h.match } })
          }
          return
        }

        const firstHit = hits[0]!
        let messageId = 'legacy'
        if (firstHit.stem === 'master') {
          messageId = 'legacyMaster'
        } else if (firstHit.stem === 'slave') {
          messageId = 'legacySlave'
        }
        context.report({
          node,
          messageId,
          data: { match: firstHit.match },
          fix(fixer: RuleFixer) {
            const raw = sourceCode.getText(node)
            const quote = raw[0]!
            if (quote === '`') {
              return fixer.replaceText(node, '`' + rebuilt + '`')
            }
            const escaped = rebuilt.replace(
              new RegExp(`\\\\|${quote}`, 'g'),
              (ch: string) => '\\' + ch,
            )
            return fixer.replaceText(node, quote + escaped + quote)
          },
        })
      },

      Program() {
        // Sweep comments — rewriting comment bodies is harmless even
        // when literal text matches "legacy" examples, because the
        // bypass comment + ignorePatterns handle external-API and
        // vendored cases.
        const comments = sourceCode.getAllComments()
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const comment = comments[i]!
          if (BYPASS_RE.test(comment.value)) {
            continue
          }
          const hits = findHits(comment.value)
          if (hits.length === 0) {
            continue
          }

          const { mutated, rebuilt } = rewriteInclusiveHits(comment.value, hits)

          if (!mutated) {
            for (let j = 0, hitsLength = hits.length; j < hitsLength; j += 1) {
              const h = hits[j]!
              let messageId = 'legacy'
              if (h.stem === 'master') {
                messageId = 'legacyMaster'
                /* c8 ignore start - unreachable: !mutated loop only contains REPORT_ONLY (master/slave) hits; else-if false-arm never fires */
              } else if (h.stem === 'slave') {
                messageId = 'legacySlave'
              }
              /* c8 ignore stop */
              context.report({
                node: comment,
                messageId,
                data: { match: h.match },
              })
            }
            continue
          }

          const firstHit = hits[0]!
          let messageId = 'legacy'
          if (firstHit.stem === 'master') {
            messageId = 'legacyMaster'
          } else if (firstHit.stem === 'slave') {
            messageId = 'legacySlave'
          }
          context.report({
            node: comment,
            messageId,
            data: { match: firstHit.match },
            fix(fixer: RuleFixer) {
              const prefix = comment.type === 'Line' ? '//' : '/*'
              const suffix = comment.type === 'Line' ? '' : '*/'
              return fixer.replaceTextRange(
                comment.range,
                prefix + rebuilt + suffix,
              )
            },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
