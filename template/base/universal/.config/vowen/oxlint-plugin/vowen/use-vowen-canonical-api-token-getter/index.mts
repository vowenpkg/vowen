/*
 * @file Per CLAUDE.md "Token hygiene → Keel API token env var" + the v6
 *   `secrets/keel-api-token` helper: reading the Keel API token directly
 *   from `process.env` misses the keychain fallback and the legacy-alias chain.
 *   Use `readKeelApiToken()` / `readKeelApiTokenSync()` from
 *   `@fleet/lib-stable/secrets/fleet-api-token`. Detects direct env
 *   reads:
 *
 *   - `process.env.KEEL_API_TOKEN`
 *   - `process.env['KEEL_API_TOKEN']`
 *   - `process.env.KEEL_API_KEY` (legacy alias — also covered by
 *     `keel-api-token-env`, but flagged here for the helper-getter rewrite)
 *     Skipped (allowed):
 *   - Files at `src/secrets/...` — the helper itself + its implementation must
 *     read `process.env`.
 *   - Lines marked with `keel-api-token-getter: allow direct-env` adjacent
 *     comment — the bootstrap/setup hooks that legitimately read env before the
 *     lib helper is available (CI runners, install scripts). No autofix: the
 *     right import-path varies per consumer (`lib-stable` for downstream keel
 *     repos, `lib` for keel-lib itself), and the right variant
 *     (`readKeelApiToken` vs `readKeelApiTokenSync`) depends on whether the
 *     caller is async-capable. Reporting only.
 */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { makeLineMatcher } from '../../lib/comment-markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule-types.mts'

const FLAGGED_PROPERTIES = new Set(['KEEL_API_KEY', 'KEEL_API_TOKEN'])

export function isProcessEnv(node: AstNode): boolean {
  if (node.type !== 'MemberExpression') {
    return false
  }
  const obj = (node as { object?: AstNode | undefined }).object
  const prop = (node as { property?: AstNode | undefined }).property
  if (!obj || !prop) {
    return false
  }
  if (
    obj.type !== 'Identifier' ||
    (obj as { name?: string | undefined }).name !== 'process'
  ) {
    return false
  }
  if (
    prop.type !== 'Identifier' ||
    (prop as { name?: string | undefined }).name !== 'env'
  ) {
    return false
  }
  return true
}

// This rule's opt-out is its OWN marker family, spelled after the getter it
// steers callers toward rather than `keel/<rule>`. It stays a regex reader:
// the keel suppression table covers `oxlint-disable`-shaped waivers, and
// folding a differently-named marker into it would make one table describe two
// grammars.
const BYPASS_RE = /keel-api-token-getter:\s*allow direct-env/

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Use readKeelApiToken / readKeelApiTokenSync from @fleet/lib-stable/secrets/fleet-api-token instead of process.env reads of KEEL_API_TOKEN / KEEL_API_KEY.',
      category: 'Best Practices',
      recommended: true,
    },
    messages: {
      directEnv:
        'Use `readKeelApiToken()` / `readKeelApiTokenSync()` from @fleet/lib-stable/secrets/fleet-api-token.',
    },
    schema: [],
  },
  create(context: RuleContext) {
    const filename =
      (context as { filename?: string | undefined }).filename ??
      (
        context as { getFilename?: (() => string) | undefined }
      ).getFilename?.() ??
      ''

    if (/\/src\/secrets\//.test(normalizePath(filename))) {
      return {}
    }

    const hasBypassComment = makeLineMatcher(context, BYPASS_RE)

    function reportName(node: AstNode, name: string) {
      if (hasBypassComment(node)) {
        return
      }
      context.report({
        node,
        messageId: 'directEnv',
        data: { name },
      })
    }

    return {
      MemberExpression(node: AstNode<'MemberExpression'>) {
        const obj = (node as { object?: AstNode | undefined }).object
        if (!obj || !isProcessEnv(obj)) {
          return
        }
        const prop = (node as { property?: AstNode | undefined }).property
        if (!prop) {
          return
        }
        const computed = (node as { computed?: boolean | undefined }).computed
        if (!computed && prop.type === 'Identifier') {
          const name = (prop as { name?: string | undefined }).name ?? ''
          if (FLAGGED_PROPERTIES.has(name)) {
            reportName(node, name)
          }
          return
        }
        if (computed && prop.type === 'Literal') {
          const v = (prop as { value?: unknown | undefined }).value
          if (typeof v === 'string' && FLAGGED_PROPERTIES.has(v)) {
            reportName(node, v)
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
