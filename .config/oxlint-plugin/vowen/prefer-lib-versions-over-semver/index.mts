/*
 * @file Discourage direct runtime imports of `semver` in favor of repository-
 *   owned version APIs where they cover the required operation. No autofix:
 *   semver's functions and range semantics do not map uniformly to the local
 *   helpers, so callers must choose an equivalent operation deliberately.
 *   Type-only imports and explicit bypass comments remain exempt.
 */

import { makeBypassChecker } from '../../lib/comment/markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Prefer repository-owned version helpers over direct semver imports.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      banned:
        'Avoid direct semver imports; use a repository-owned version helper when it provides the required operation.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const hasBypassComment = makeBypassChecker(
      context,
      'vowen/prefer-lib-versions-over-semver',
    )
    const filename = context.getFilename?.() ?? context.physicalFilename ?? ''
    // A wrapper file (vowen-lib's own versions/* implementation) legitimately
    // imports the upstream package. Skip everything under src/external/.
    if (filename.includes('/src/external/')) {
      return {}
    }
    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        const source = node.source
        if (source?.type !== 'Literal' || typeof source.value !== 'string') {
          return
        }
        const spec = source.value
        // Match `semver` or `semver/<subpath>` exactly. Reject substrings like
        // `my-semver`.
        if (spec !== 'semver' && !spec.startsWith('semver/')) {
          return
        }
        // Type-only imports don't ship runtime code; the runtime-dep concern
        // doesn't apply.
        if (node.importKind === 'type') {
          return
        }
        if (hasBypassComment(node)) {
          return
        }
        context.report({ node: source, messageId: 'banned' })
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
