/*
 * @file Forbid an INTERNAL / PRIVATE path reference inside a source-code
 *   comment. Mirrors the `private-paths-are-absent-at-edit` edit-time hook and
 *   the `.vowen/scripts/check/private-paths-are-absent-at-commit.mts` commit-time check
 *   (three surfaces, one rule — code is law). The incident: an agent leaked a
 *   scaffolding-repo plans-directory path into a public napi-rs source
 *   comment, disclosing internal vowen layout. Patterns:
 *     - paths under the plans or reports directories, untracked operator notes
 *     - `socket-<repo>/.claude/…`, another vowen repo's private tree
 *     - `/Users/<user>/…` (absolute home path — username + local layout)
 *     - `../socket-<repo>/…` (sibling vowen-repo relative path — dev-box layout)
 *   Only comments are inspected; a path in a string literal or real code is
 *   left alone. No autofix — the only correct fix is removing the reference,
 *   which the author must judge.
 */

import { suppressionWaives } from '../../../../packages/ai/catalog/hooks/vowen/_shared/suppression-rules.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// Pattern set, byte-identical to _shared/private-paths.mts (separate bundle
// trees can't share a module). Each entry's `kind` keys the message data.
const PATTERNS: ReadonlyArray<{ readonly kind: string; readonly re: RegExp }> =
  [
    {
      kind: 'an untracked .claude/plans|reports path',
      re: /(?:^|[\s"'`([{<])\.?\/?\.claude\/(?:plans|reports)\/[^\s"'`)\]}>]+/i,
    },
    {
      kind: "another vowen repo's private .claude/ tree",
      re: /(?:^|[\s"'`([{<])socket-[a-z0-9][a-z0-9-]*\/\.claude\/[^\s"'`)\]}>]*/i,
    },
    {
      kind: 'an absolute /Users/<user>/ home path',
      re: /(?:^|[\s"'`([{<])\/Users\/[^/\s"'`)\]}>]+\/[^\s"'`)\]}>]*/,
    },
    {
      kind: 'a ../socket-<repo>/ sibling vowen-repo relative path',
      re: /(?:^|[\s"'`([{<])\.\.\/socket-[a-z0-9][a-z0-9-]*\/[^\s"'`)\]}>]*/i,
    },
  ]

// Canonical vowen PLACEHOLDER owners — documentation, never a real leak. A
// comment that uses `socket-foo`, the placeholder sibling repo, or a bespoke
// single-char / ellipsis home stand-in is SHOWING the pattern it documents, not
// leaking a real path. Matched against the captured path's owner segment.
const PLACEHOLDER_MATCH_RE =
  /(?:^|[/.])(?:socket-foo\b|Users\/(?:\.\.\.|me|x)(?:\/|$))/

// A comment carrying any same-intent opt-out marker is exempt — the author is
// deliberately SHOWING the pattern, a doc example, this repo's own report path.

/**
 * The first NON-placeholder private-path match in `value`, or undefined.
 * `value` is a comment body, delimiters stripped by oxlint. Exported for unit
 * tests.
 */
export function firstPrivatePath(
  value: string,
): { readonly kind: string; readonly match: string } | undefined {
  for (let i = 0, { length } = PATTERNS; i < length; i += 1) {
    const { kind, re } = PATTERNS[i]!
    const m = re.exec(value)
    if (m) {
      const match = m[0].replace(/^[\s"'`([{<]/, '')
      if (PLACEHOLDER_MATCH_RE.test(match)) {
        continue
      }
      return { kind, match }
    }
  }
  return undefined
}

// Mirrors the commit-time check's waiver set so the two surfaces agree.
function waivesPrivatePath(text: string): boolean {
  return (
    suppressionWaives(text, 'vowen/no-private-path-in-source') ||
    suppressionWaives(text, 'vowen/personal-path-placeholders') ||
    suppressionWaives(text, 'vowen/no-cross-repo-path')
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid an internal/private path (`.claude/plans|reports/…`, `socket-<repo>/.claude/…`, `/Users/<user>/…`, `../socket-<repo>/…`) inside a source-code comment; it leaks internal vowen layout into committed source.',
      category: 'Possible Errors',
      recommended: true,
    },
    schema: [],
    messages: {
      privatePath:
        'Comment references {{kind}} (`{{match}}`) — an internal path; remove it, describe the constraint.',
    },
  },

  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    return {
      Program() {
        const comments = sourceCode.getAllComments
          ? sourceCode.getAllComments()
          : []
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const comment = comments[i]!
          if (waivesPrivatePath(String(comment.value ?? ''))) {
            continue
          }
          const hit = firstPrivatePath(comment.value)
          if (!hit) {
            continue
          }
          context.report({
            node: comment as unknown as AstNode,
            messageId: 'privatePath',
            data: { kind: hit.kind, match: hit.match },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
