/*
 * @file Ban `\n` inside string literals passed to `logger.<method>(...)`. The
 *   logger's symbol-prefixed methods (`success`, `fail`, `warn`, `info`) own
 *   the line-leading visual. Embedding `\n` smuggles raw line breaks into a
 *   single call and makes the output inconsistent with the indentation/grouping
 *   the logger applies. Canonical rewrite: split the call into two. The blank
 *   line uses a stream-matched logger call. The message uses a semantic method
 *   picked from the emoji found in the string (✗/❌ → .fail, ✓/✔/✅ → .success, ⚠
 *   → .warn, etc.). The semantic method wins over the original method name —
 *   `logger.error('\n✗ ...')` becomes `logger.error('')` +
 *   `logger.fail('...')`. Stream mapping: .log → stdout → blank uses
 *   logger.log('') .error / .fail / .success / .warn / .info / .step / .substep
 *   → stderr → blank uses logger.error('') Order: leading \n → blank line
 *   first, then message trailing \n → message first, then blank line Catches:
 *   logger.error('\n✗ Build failed:', e) → logger.error('') →
 *   logger.fail('Build failed:', e) logger.success('✓ Done\n') →
 *   logger.success('Done') → logger.error('') // .success goes to stderr
 *   logger.log(`build/${mode}/out\n`) → logger.log(`build/${mode}/out`) →
 *   logger.log('') // .log goes to stdout Autofix scope:
 *
 *   - Single-string-argument calls with leading or trailing `\n` (the dominant
 *     shape in scripts): autofix splits into two statements with the correct
 *     blank-line + semantic methods.
 *   - Multi-argument calls (label + payload) and embedded `\n` mid-string: no
 *     autofix. The fix needs author judgment because the original string may
 *     carry meaningful chars between the emoji and the rest, and the extra args
 *     change the rewrite shape. The warning text names both the stream-matched
 *     blank- line method and the emoji-matched semantic method.
 */

// stderr-bound methods (per Logger#getTargetStream). `log` is the
// only stdout-bound method; everything semantic + `error` go to
// stderr. Blank lines for these use `logger.error('')` so the
// blank-line + message land on the same stream.

import type {
  AstNode,
  RuleContext,
  RuleFix,
  RuleFixer,
} from '../../lib/rule-types.mts'

const STDERR_METHODS = new Set([
  'error',
  'fail',
  'info',
  'progress',
  'skip',
  'step',
  'substep',
  'success',
  'warn',
])

// All logger methods the rule checks. Excludes `dir`, `group`,
// `groupEnd`, etc. no semantic-symbol shape.
const LOGGER_METHODS = new Set([
  'error',
  'fail',
  'info',
  'log',
  'progress',
  'skip',
  'step',
  'substep',
  'success',
  'warn',
])

// This rule defines the emoji→method table it scans for.

/* oxlint-disable keel/no-status-emoji -- emoji table data */
// Mirrors @fleet/lib-stable/logger/default's LOG_SYMBOLS (built by
// `symbols-builder.ts`). Each method has a Unicode form + an ASCII
// fallback, plus variants authors commonly hand-type:
//   fail ✖/× (✗✘❌❎✖️)   info ℹ/i (ℹ️)   progress ∴/:.   skip ↻/@   step →/>
//   success ✔/√ (✓✅☑☑️✔️)   warn ⚠/‼ (⚠️❗❕🚨⛔)
//
// Two scan passes: ANYWHERE (`UNAMBIGUOUS_EMOJI`) matches symbols that never
// appear in normal prose (Unicode forms + visually distinct ASCII
// fallbacks like √ × ‼ :.) anywhere in the string. ANCHORED
// (`AMBIGUOUS_FALLBACK`) covers fallbacks that DO appear in prose (`i`,
// `>`, `@`, `:`) — only matched at the START of the string followed by
// whitespace, the prefix shape the logger emits.
//
// Keep in lockstep with `keel-lib/src/logger/symbols-builder.ts` and this
// repo's `no-status-emoji/index.mts`.
// UNAMBIGUOUS — match anywhere in the string. These shapes don't
// appear in normal log prose. Includes both the Unicode forms +
// distinct emoji variants authors hand-write (✅ ❌ ❗ 🚨 etc.) +
// the visually unique ASCII fallbacks (√, ×, ‼).
const UNAMBIGUOUS_EMOJI = {
  '‼': 'warn',
  '×': 'fail',
  '√': 'success',
  '☑': 'success',
  '☑️': 'success',
  '⚠': 'warn',
  '⚠️': 'warn',
  '⛔': 'warn',
  '✅': 'success',
  '✓': 'success',
  '✔': 'success',
  '✔️': 'success',
  '✖': 'fail',
  '✖️': 'fail',
  '✗': 'fail',
  '✘': 'fail',
  '❌': 'fail',
  '❎': 'fail',
  '❕': 'warn',
  '❗': 'warn',
  '🚨': 'warn',
  ℹ: 'info',
  ℹ️: 'info',
}

// ANCHORED — match only at the start of the string, followed by
// whitespace. These shapes can appear in normal prose mid-string
// ("config → output", "a > b", "log :. info", "step ↻ retry") but
// at the prefix position they're status symbols. Mirrors how
// keel-lib's `stripLoggerSymbols` only strips at `^`.
const ANCHORED_FALLBACK = {
  ':.': 'progress',
  '@': 'skip',
  '→': 'step',
  '↻': 'skip',
  '>': 'step',
  '∴': 'progress',
  i: 'info',
}

const ANCHORED_FALLBACK_PREFIX_RE = new RegExp(
  `^(${Object.keys(ANCHORED_FALLBACK)
    .map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})\\s`,
)
/* oxlint-enable keel/no-status-emoji */

const UNAMBIGUOUS_LIST = Object.keys(UNAMBIGUOUS_EMOJI)

/**
 * Return the first known status emoji + its method, or undefined.
 *
 * Two passes: unambiguous shapes match anywhere in the string;
 * ANCHORED_FALLBACK shapes only match at the start followed by whitespace.
 */
export function findStatusEmoji(
  value: string,
): { emoji: string; method: string | undefined } | undefined {
  // Strip a single leading whitespace burst (\n / spaces) so the
  // anchored scan sees the visible-character start. This is how the
  // logger renders too — `\n` then symbol then space.
  const trimmed = value.replace(/^[\n\r\t ]+/, '')

  const anchored = ANCHORED_FALLBACK_PREFIX_RE.exec(trimmed)
  if (anchored?.[1]) {
    return {
      emoji: anchored[1],
      method: (ANCHORED_FALLBACK as Record<string, string>)[anchored[1]],
    }
  }

  for (let i = 0, { length } = UNAMBIGUOUS_LIST; i < length; i += 1) {
    const emoji = UNAMBIGUOUS_LIST[i]!
    if (value.includes(emoji)) {
      return {
        emoji,
        method: (UNAMBIGUOUS_EMOJI as Record<string, string>)[emoji],
      }
    }
  }
  return undefined
}

/**
 * Return the blank-line logger call for a given message method.
 */
export function blankCallFor(method: string): string {
  return STDERR_METHODS.has(method) ? "logger.error('')" : "logger.log('')"
}

/**
 * The `[start, end]` source offsets of a node, or undefined when either is
 * unavailable — no rewrite beats a corrupting one.
 */
function nodeSourceRange(node: AstNode): [number, number] | undefined {
  const start = node.range?.[0] ?? node.start
  const end = node.range?.[1] ?? node.end
  if (typeof start !== 'number' || typeof end !== 'number') {
    return undefined
  }
  return [start, end]
}

/**
 * The cooked text of a template quasi, or undefined when it carries none.
 */
function quasiText(
  quasi: AstNode<'TemplateElement'> | undefined,
): string | undefined {
  const cooked = quasi?.value?.cooked
  return typeof cooked === 'string' ? cooked : undefined
}

/**
 * True when the ONLY newline across a template's quasis is the leading run of
 * the first one — the shape the leading-newline rewrite can lift out.
 */
function hasOnlyLeadingNewline(
  quasis: ReadonlyArray<AstNode<'TemplateElement'>>,
): boolean {
  return quasis.every((q, i) => {
    const c = q.value?.cooked
    if (typeof c !== 'string') {
      return false
    }
    if (i === 0) {
      return c.lastIndexOf('\n') === 0
    }
    return !c.includes('\n')
  })
}

/**
 * True when the ONLY newline across a template's quasis is the trailing run of
 * the last one — the shape the trailing-newline rewrite can lift out.
 */
function hasOnlyTrailingNewline(
  quasis: ReadonlyArray<AstNode<'TemplateElement'>>,
): boolean {
  return quasis.every((q, i, arr) => {
    const c = q.value?.cooked
    if (typeof c !== 'string') {
      return false
    }
    if (i === arr.length - 1) {
      // Last quasi: only the trailing-\n run is allowed.
      return !c.replace(/\n+$/, '').includes('\n')
    }
    return !c.includes('\n')
  })
}

/**
 * The parts an edge-newline finding reports: the semantic method the status
 * emoji names, the stream-matched blank-line call, and the message data. The
 * semantic method wins over the original; with no emoji the original stands.
 */
interface TemplateSplitParts {
  blankCall: string
  data: Record<string, string>
  hasEmoji: boolean
  semanticMethod: string
}

function templateSplitParts(
  cooked: string,
  origMethod: string,
): TemplateSplitParts {
  const found = findStatusEmoji(cooked)
  const semanticMethod = found?.method ?? origMethod
  const blankCall = blankCallFor(semanticMethod)
  return {
    blankCall,
    data: {
      blankCall,
      emoji: found?.emoji ?? '',
      origMethod,
      semanticMethod,
    },
    hasEmoji: Boolean(found),
    semanticMethod,
  }
}

/**
 * @type {import('eslint').Rule.RuleModule}
 */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban \\n in string literals passed to logger.<method>(); split into a stream-matched blank-line call + an emoji-matched semantic call.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      leadingNewline:
        'Logger {{origMethod}}() string starts with \\n; use {{blankCall}} then logger.{{semanticMethod}}().',
      leadingNewlineNoEmoji:
        'Logger {{origMethod}}() string starts with \\n; use {{blankCall}} then logger.{{origMethod}}().',
      trailingNewline:
        'Logger {{origMethod}}() string ends with \\n; use logger.{{semanticMethod}}() then {{blankCall}}.',
      trailingNewlineNoEmoji:
        'Logger {{origMethod}}() string ends with \\n; use logger.{{origMethod}}() then {{blankCall}}.',
      embeddedNewline:
        'Logger {{origMethod}}() string has an embedded \\n; split into separate logger calls.',
    },
    schema: [],
  },
  create(context: RuleContext) {
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode

    /**
     * Walk up from a node to its enclosing ExpressionStatement. Returns
     * undefined if the call isn't a top-level statement (e.g. it's inside a
     * conditional expression or assignment) — those shapes are too contextual
     * to autofix.
     */
    function enclosingStatement(node: AstNode): AstNode | undefined {
      let cur = node.parent
      while (cur) {
        if (cur.type === 'ExpressionStatement') {
          return cur
        }
        if (
          cur.type === 'ArrowFunctionExpression' ||
          cur.type === 'BlockStatement' ||
          cur.type === 'FunctionDeclaration' ||
          cur.type === 'FunctionExpression' ||
          cur.type === 'Program'
        ) {
          return undefined
        }
        cur = cur.parent
      }
      return undefined
    }

    /**
     * Find the indentation, leading whitespace on its line, of `node`.
     */
    function indentOf(node: AstNode): string {
      const text = sourceCode.getText()
      const start = node.range?.[0] ?? node.start
      if (typeof start !== 'number') {
        return ''
      }
      let lineStart = start
      while (lineStart > 0 && text[lineStart - 1] !== '\n') {
        lineStart -= 1
      }
      let i = lineStart
      while (i < start && (text[i] === '\t' || text[i] === ' ')) {
        i += 1
      }
      return text.slice(lineStart, i)
    }

    /**
     * Quote a string for source output. Uses single quotes by default; if the
     * value contains a single quote, falls back to double quotes.
     */
    function quoteString(value: string): string {
      if (!value.includes("'")) {
        // Escaping backslashes in string output, not normalizing a path
        // separator.
        // oxlint-disable-next-line keel/prefer-vowen-lib-normalize-path -- escaping
        return `'${value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}'`
      }
      // Escaping backslashes in string output, not normalizing a path
      // separator.
      // oxlint-disable-next-line keel/prefer-vowen-lib-normalize-path -- escaping
      return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
    }

    /**
     * If `node` is an argument of a call to `logger.<method>(...)`, return that
     * method name. Otherwise return undefined.
     */
    function loggerMethodForArg(node: AstNode) {
      const parent = node.parent
      if (!parent || parent.type !== 'CallExpression') {
        return undefined
      }
      if (!parent.arguments.some(argument => argument === node)) {
        return undefined
      }
      const callee = parent.callee
      if (callee.type !== 'MemberExpression') {
        return undefined
      }
      const objectName =
        callee.object.type === 'Identifier' ? callee.object.name : undefined
      const propName =
        callee.property.type === 'Identifier' ? callee.property.name : undefined
      if (objectName !== 'logger' || !propName) {
        return undefined
      }
      if (!LOGGER_METHODS.has(propName)) {
        return undefined
      }
      return propName
    }

    function classifyNewline(value: string): string | undefined {
      if (value.startsWith('\n')) {
        return 'leading'
      }
      if (value.endsWith('\n')) {
        return 'trailing'
      }
      /* c8 ignore start - callers always pre-check value.includes('\n') before calling; embedded + return-undefined arms are never reached with a no-\n string */
      if (value.includes('\n')) {
        return 'embedded'
      }
      return undefined
      /* c8 ignore stop */
    }

    /**
     * The autofix for a logger call whose single string Literal argument
     * carries an edge newline: two statements, the blank line and the message,
     * ordered by which edge held the newline. Undefined when the shape is not
     * safe to rewrite mechanically — a template quasi, a multi-argument call,
     * or a call that is not the whole statement.
     */
    function edgeLiteralFix(
      node: AstNode,
      value: string,
      placement: string,
      messageMethod: string,
      blankCall: string,
    ): ((fixer: RuleFixer) => RuleFix) | undefined {
      const call = node.parent
      const stmt = call ? enclosingStatement(call) : undefined
      if (
        node.type !== 'Literal' ||
        typeof node.value !== 'string' ||
        !call ||
        call.type !== 'CallExpression' ||
        call.arguments.length !== 1 ||
        call.arguments[0] !== node ||
        !stmt
      ) {
        return undefined
      }
      const stripped =
        placement === 'leading'
          ? value.replace(/^\n+/, '')
          : value.replace(/\n+$/, '')
      const indent = indentOf(stmt)
      const messageCall = `logger.${messageMethod}(${quoteString(stripped)})`
      const replacement =
        placement === 'leading'
          ? `${blankCall}\n${indent}${messageCall}`
          : `${messageCall}\n${indent}${blankCall}`
      // Replace the call itself, not the surrounding ExpressionStatement, so
      // any trailing `;` or comment stays put.
      return (fixer: RuleFixer) => fixer.replaceText(call, replacement)
    }

    /**
     * Build the report payload for a literal value bound to a
     * logger.<origMethod>(...) call. Emits an autofix only when the call is
     * `logger.X('<value>')` with exactly one Literal arg, lives in a plain
     * ExpressionStatement, and the newline placement is leading or trailing
     * not embedded. Multi-arg + embedded shapes stay unfixed — the rewrite
     * needs author judgment.
     */
    function reportFor(node: AstNode, value: string, origMethod: string): void {
      const placement = classifyNewline(value)
      /* c8 ignore start - callers always pass strings that include '\n'; classifyNewline never returns undefined here */
      if (!placement) {
        return
      }
      /* c8 ignore stop */

      if (placement === 'embedded') {
        context.report({
          node,
          messageId: 'embeddedNewline',
          data: { origMethod },
        })
        return
      }

      const found = findStatusEmoji(value)
      const semanticMethod = found?.method
      const emoji = found?.emoji
      // Stream of the message in the rewrite — semantic method wins
      // when there's a status emoji; otherwise stay with the original.
      const messageMethod = semanticMethod ?? origMethod
      const blankCall = blankCallFor(messageMethod)

      const messageIdSuffix = semanticMethod ? 'Newline' : 'NewlineNoEmoji'
      const messageId = `${placement}${messageIdSuffix}`

      const fixFn = edgeLiteralFix(
        node,
        value,
        placement,
        messageMethod,
        blankCall,
      )

      context.report({
        node,
        messageId,
        data: {
          origMethod,
          semanticMethod: semanticMethod ?? origMethod,
          emoji: emoji ?? '',
          blankCall,
        },
        ...(fixFn ? { fix: fixFn } : {}),
      })
    }

    /**
     * Report an EDGE-newline template with its autofix: a leading newline
     * becomes a blank-line call BEFORE the message, a trailing one a blank-line
     * call AFTER it. Returns true when a finding was reported, so the caller
     * skips the unfixable fallback. False means no edge shape matched, or the
     * node carries no source range — no rewrite beats a corrupting one.
     */
    function emitEdgeTemplateSplit(
      node: AstNode<'TemplateLiteral'>,
      call: AstNode,
      stmt: AstNode,
      origMethod: string,
    ): boolean {
      const range = nodeSourceRange(node)
      if (!range) {
        return false
      }
      const originalTpl = sourceCode.getText().slice(range[0], range[1])
      const indent = indentOf(stmt)
      const firstQuasi = node.quasis[0]
      const firstCooked = quasiText(firstQuasi)
      if (
        firstCooked !== undefined &&
        firstCooked.startsWith('\n') &&
        hasOnlyLeadingNewline(node.quasis)
      ) {
        const parts = templateSplitParts(firstCooked, origMethod)
        // The template's source starts with a backtick then the raw first
        // quasi. Strip the leading newline off the SOURCE representation to
        // keep escape parity, matching whole `\n` escapes: the earlier
        // `\\?n+` was greedy and ate a following literal `n`
        // (`\nnext steps` became `ext steps`).
        // oxlint-disable-next-line keel/require-regex-comment -- documented above
        const stripped = originalTpl.slice(1).replace(/^(?:\\n)+/, '')
        // oxlint-disable-next-line keel/require-regex-comment -- documented above
        const newTpl = `\`${stripped.replace(/^\n+/, '')}`
        const newCall = `logger.${parts.semanticMethod}(${newTpl})`
        context.report({
          node: firstQuasi!,
          messageId: parts.hasEmoji
            ? 'leadingNewline'
            : 'leadingNewlineNoEmoji',
          data: parts.data,
          fix(fixer: RuleFixer) {
            return fixer.replaceText(
              call,
              `${parts.blankCall}\n${indent}${newCall}`,
            )
          },
        })
        return true
      }
      const lastQuasi = node.quasis[node.quasis.length - 1]
      const lastCooked = quasiText(lastQuasi)
      if (
        lastCooked !== undefined &&
        lastCooked.endsWith('\n') &&
        hasOnlyTrailingNewline(node.quasis)
      ) {
        const parts = templateSplitParts(lastCooked, origMethod)
        // Drop the closing backtick, strip the trailing newline run off the
        // source representation, then put the closing backtick back on.
        // oxlint-disable-next-line keel/require-regex-comment -- documented above
        const newTpl = `${originalTpl.slice(0, -1).replace(/(?:\\n|\n)+$/, '')}\``
        const newCall = `logger.${parts.semanticMethod}(${newTpl})`
        context.report({
          node: lastQuasi!,
          messageId: parts.hasEmoji
            ? 'trailingNewline'
            : 'trailingNewlineNoEmoji',
          data: parts.data,
          fix(fixer: RuleFixer) {
            return fixer.replaceText(
              call,
              `${newCall}\n${indent}${parts.blankCall}`,
            )
          },
        })
        return true
      }
      return false
    }

    return {
      Literal(node: AstNode<'Literal'>) {
        const value = typeof node.value === 'string' ? node.value : undefined
        if (!value || !value.includes('\n')) {
          return
        }
        const origMethod = loggerMethodForArg(node)
        if (!origMethod) {
          return
        }
        reportFor(node, value, origMethod)
      },
      TemplateLiteral(node: AstNode<'TemplateLiteral'>) {
        const origMethod = loggerMethodForArg(node)
        if (!origMethod) {
          return
        }
        // Autofix only applies to an EDGE newline: the first quasi leading with
        // one, or the last quasi trailing one, in a single-argument call that
        // is the whole statement. Mixed shapes — embedded \n, several
        // newlines, a mid-template quasi — fall through to the report below.
        const call = node.parent
        /* c8 ignore start - `call` is always truthy here: loggerMethodForArg pre-checked node.parent.type === 'CallExpression' so the ternary false-arm (undefined) is unreachable */
        const stmt = call ? enclosingStatement(call) : undefined
        /* c8 ignore stop */
        if (
          stmt &&
          call.type === 'CallExpression' &&
          call.arguments.length === 1 &&
          call.arguments[0] === node &&
          emitEdgeTemplateSplit(node, call, stmt, origMethod)
        ) {
          return
        }
        // Fallback: report without fix for shapes we can't safely
        // mechanically rewrite (embedded \n, mid-template \n, etc.).
        for (const quasi of node.quasis) {
          const cooked = quasiText(quasi)
          if (cooked === undefined || !cooked.includes('\n')) {
            continue
          }
          reportFor(quasi, cooked, origMethod)
          return
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
