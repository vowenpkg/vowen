/*
 * @file Forbid file-scope `oxlint-disable <rule>` comments — every exemption
 *   must be justified per call site via `oxlint-disable-next-line <rule> --
 *   <reason>`. Why: a file-scope `/* oxlint-disable
 *   keel/no-console-prefer-logger *\/` block at the top of a file silently
 *   exempts the entire file from a keel rule. The exemption applies to lines
 *   the author never thought about — including future edits — and the reason
 *   field at the top is easy to forget by the time someone adds a new call
 *   below. Inline `oxlint-disable-next-line keel/<rule> -- <reason>` forces
 *   the author to write a fresh justification per call site, which surfaces in
 *   code review and in `git blame` next to the actual disabled code. Allowed:
 *
 *   - `// oxlint-disable-next-line <rule> -- <reason>`, per call site
 *   - `/* oxlint-disable-next-line <rule> *\/` block form, also per call
 *   - File-scope disable for **plugin-internal rules** where the file itself
 *     defines the rule and intentionally contains the banned shape as
 *     lookup-table data (e.g. `no-status-emoji` containing the emoji it bans).
 *     Matched by file path: any file under the plugin's rule subtree
 *     `.config/vowen/oxlint-plugin/{keel,repo}/<id>/` is exempt from this rule.
 *     Banned:
 *   - `/* oxlint-disable <rule> *\/` at file scope (no `-next-line`)
 *   - `// oxlint-disable <rule>` at file scope (no `-next-line`)
 *   - Block `oxlint-enable` toggles that come paired with file-scope
 *     `oxlint-disable` blocks — same anti-pattern. No autofix: the rule reports
 *     each file-scope disable; the human moves each one to the call site that
 *     needs it (or removes it if the code can be rewritten to satisfy the
 *     rule).
 */

// Path-recognition helpers shared with sibling rules. See
// `../lib/vowen-paths.mts` for the rationale behind each exemption.
import { isPathsModule, isPluginInternalPath } from '../../lib/vowen-paths.mts'
import {
  isLockstepMirror,
  isLockstepMirrorExemptRule,
} from '../../lib/lockstep-mirror.mts'
import type { AstNode, RuleContext } from '../../lib/rule-types.mts'

// Matches a comment line that opens with `/*` or `//`, then has `oxlint-disable`
// NOT followed by `-next-line` — i.e. a file-scope disable directive.
const FILE_SCOPE_DISABLE_RE =
  /^\s*(?:\/\*|\/\/)\s*oxlint-disable(?!-next-line)\s+/

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Forbid file-scope `oxlint-disable` comments; require `oxlint-disable-next-line` per call site so each exemption is independently justified.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      fileScopeDisable:
        'File-scope `oxlint-disable {{rule}}` exempts the whole file; use `oxlint-disable-next-line {{rule}} -- <reason>`.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    if (isPluginInternalPath(filename) || isPathsModule(filename)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    // A declared verbatim upstream mirror MAY carry a file-scope disable, but
    // ONLY for rules in LOCKSTEP_MIRROR_EXEMPT_RULES (curly + any future core
    // rule the keel doesn't own — socket rules self-exempt on the marker and
    // need no disable line). A disable naming anything outside the allowlist is
    // still reported. See lib/lockstep-mirror.mts.
    const mirror = isLockstepMirror(context)
    return {
      Program(_node: AstNode<'Program'>) {
        const comments =
          (sourceCode.getAllComments && sourceCode.getAllComments()) || []
        for (let i = 0, { length } = comments; i < length; i += 1) {
          const c = comments[i]!
          const raw = c.value || ''
          // Skip JSDoc blocks. They start with a leading `*` after the
          // comment opener (`/**`), which sourceCode preserves as the
          // first char of `value`. JSDoc carries documentation prose
          // — including examples of the banned shape — not directives.
          if (c.type === 'Block' && raw.startsWith('*')) {
            continue
          }
          // sourceCode strips the leading `/*` or `//`; reconstruct so
          // the regex sees the directive line as authored.
          const reconstructed = `${c.type === 'Block' ? '/*' : '//'}${raw}`
          if (!FILE_SCOPE_DISABLE_RE.test(reconstructed)) {
            continue
          }
          // Captures one or more whitespace-separated rule names after `oxlint-disable`.
          const m = /oxlint-disable\s+([^\s*]+(?:\s+[^\s*]+)*)/.exec(
            reconstructed,
          )
          const ruleName = m?.[1] ? m[1].trim() : '<rule>'
          // A declared mirror permits a file-scope disable only when EVERY rule
          // it names is in LOCKSTEP_MIRROR_EXEMPT_RULES. One stray non-exempt
          // name, or a marker-less file, falls through to the report.
          if (mirror && ruleName !== '<rule>') {
            const names = ruleName.split(/\s+/).filter(Boolean)
            if (names.every(isLockstepMirrorExemptRule)) {
              continue
            }
          }
          context.report({
            node: c,
            messageId: 'fileScopeDisable',
            data: { rule: ruleName },
          })
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
