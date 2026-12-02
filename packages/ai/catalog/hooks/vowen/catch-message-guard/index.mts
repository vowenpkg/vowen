// Claude Code PreToolUse hook — catch-message-guard.
//
// Blocks Edit/Write operations that introduce `${<binding>.message}`
// inside a `catch (<binding>)` block. The bare `.message` access
// silently prints `"undefined"` when the thrown value isn't an
// `Error` — use `errorMessage(<binding>)` instead.
//
// The hook walks the *added* lines (computed from the edit's
// new_string / content), tracks open `catch (<binding>)` regions
// by brace-counting, and flags `${<binding>.message}` reads inside
// those regions. Pre-existing violations in the surrounding file
// are not flagged, the hook is for new regressions.
//
// Bypass: `Allow catch-message bypass` typed verbatim in a recent
// user turn. Per-call-site bypass: `// ok: catch-message <reason>`
// on the offending line.
//
// Skips:
//   - Files outside `*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}`
//   - Test trees (`**/test/**`, `**/tests/**`, `**/__tests__/**`)
//
// Fails open on regex / parse errors.

import { safeReadFileSync } from '../_shared/safe-read-file.mts'
import { normalizePath } from '../_shared/normalize-path.mts'

import { resolveEditedText } from '../_shared/payload.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'

const BYPASS_PHRASE = 'Allow catch-message bypass'
const BINDING_BYPASS_PHRASE = 'Allow catch-binding-name bypass'
const PER_LINE_MARKER = /\/\/\s*ok:\s*catch-(?:binding|message)\b/

const JS_TS_EXT_RE = /\.(?:ts|mts|cts|tsx|js|mjs|cjs|jsx)$/i
const TEST_TREE_RE = /(?:^|\/)(?:test|tests|__tests__)\//

// Vowen convention: catch bindings are named `e`. `err` / `error` /
// other names are nudged toward `e` so the convention stays uniform
// (the catch-message rule references `${e.message}` everywhere, so
// keeping the binding name consistent makes the message helper
// suggestions copy-paste cleanly).
const CATCH_WRONG_BINDING_RE =
  /\bcatch\s*\(\s*(?!_|e\s*[):])(?<bind>[A-Za-z_$][\w$]*)\s*(?::[^)]+)?\)\s*\{/g

// Match the opening of a catch block. The binding is captured.
// JS-syntax-only `catch {}`, no binding, is skipped.
const CATCH_OPEN_RE =
  /\bcatch\s*\(\s*(?<binding>[A-Za-z_$][\w$]*)\s*(?::[^)]+)?\)\s*\{/g

interface Finding {
  readonly binding: string
  readonly line: number
  readonly source: string
}

interface BindingFinding {
  readonly line: number
  readonly binding: string
  readonly source: string
}

// Find every `catch (<not-e>)` opening on lines that don't carry the
// per-line marker. Pre-existing violations in the before-text are
// filtered out by the caller.
export function findWrongBindings(after: string): BindingFinding[] {
  const lines = after.split(/\r?\n/)
  const out: BindingFinding[] = []
  for (let i = 0; i < lines.length; i += 1) {
    /* c8 ignore next - split() always yields strings, never undefined */
    const raw = lines[i] ?? ''
    if (PER_LINE_MARKER.test(raw)) {
      continue
    }
    const code = stripLineComment(raw)
    CATCH_WRONG_BINDING_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = CATCH_WRONG_BINDING_RE.exec(code)) !== null) {
      out.push({
        line: i + 1,
        binding: m.groups!['bind']!,
        source: raw.trim(),
      })
    }
  }
  return out
}

export function isJsOrTs(filePath: string): boolean {
  return JS_TS_EXT_RE.test(filePath)
}

export function isTestTree(filePath: string): boolean {
  return TEST_TREE_RE.test(normalizePath(filePath))
}

// Walk the after-text and find every `${<binding>.message}` inside an
// open `catch (<binding>)` region. Brace counting tracks region depth;
// not a real parser, but precise enough — the false-positive surface
// is "nested function declared inside catch reads its own arg named
// the same as the catch binding," which is rare and the per-line
// marker handles it.
//
// Lines containing the per-line marker are skipped.
export function findCatchMessageViolations(after: string): Finding[] {
  const lines = after.split(/\r?\n/)
  const findings: Finding[] = []
  const stack: Array<{ binding: string; depth: number }> = []
  let braceDepth = 0
  for (let i = 0; i < lines.length; i += 1) {
    /* c8 ignore next - split() always yields strings, never undefined */
    const raw = lines[i] ?? ''
    if (PER_LINE_MARKER.test(raw)) {
      braceDepth = adjustDepth(raw, braceDepth, stack)
      continue
    }
    // Strip line comments to avoid matching `// catch (x) { ${x.message} }`.
    const code = stripLineComment(raw)
    // Compute pending catch openings on this line. The catch block's
    // `{` IS one of the braces on the line; counting it via
    // adjustDepth would close the previous `try {` first and reopen
    // at the same depth. Defer frame pushes until adjustDepth has
    // processed all braces, then push at the resulting depth.
    let m: RegExpExecArray | null
    CATCH_OPEN_RE.lastIndex = 0
    const pending: string[] = []
    while ((m = CATCH_OPEN_RE.exec(code)) !== null) {
      pending.push(m.groups!['binding']!)
    }
    // Look for ${<binding>.message} for any currently-open binding
    // BEFORE updating depth, so the line that closes the catch
    // doesn't lose its frame mid-line.
    if (stack.length > 0) {
      for (let j = 0, { length: len } = stack; j < len; j += 1) {
        const frame = stack[j]!
        const bind = frame.binding
        const bindMessageRe = new RegExp(
          `\\$\\{\\s*${escapeRegex(bind)}\\.message\\b`,
        )
        if (bindMessageRe.test(code)) {
          findings.push({
            binding: bind,
            line: j + 1,
            source: raw.trim(),
          })
        }
      }
    }
    braceDepth = adjustDepth(code, braceDepth, stack)
    for (let j = 0, { length: len } = pending; j < len; j += 1) {
      const binding = pending[j]!
      stack.push({ binding, depth: braceDepth })
    }
  }
  return findings
}

/**
 * Index of the quote that closes the string opened at `start`, or the last
 * index of `code` when the string runs off the end of the line. Backslash
 * escapes are honoured.
 */
function skipQuotedString(code: string, start: number): number {
  const quote = code[start]
  for (let i = start + 1; i < code.length; i += 1) {
    const ch = code[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === quote) {
      return i
    }
  }
  return code.length - 1
}

/**
 * Index of the `}` that closes the `${` starting at `start`, or the last index
 * of `code` when it never closes. Template expressions are opaque to the
 * brace counter: their braces are matched by the template machinery, not by
 * the ordinary block braces this scanner tracks.
 */
function skipTemplateExpression(code: string, start: number): number {
  let open = 1
  let i = start + 2
  while (i < code.length && open > 0) {
    const ch = code[i]
    if (ch === '{') {
      open += 1
    } else if (ch === '}') {
      open -= 1
    }
    i += 1
  }
  return i - 1
}

/**
 * Index of the backtick that closes the template literal opened at `start`,
 * or the last index of `code` when it runs off the end of the line.
 */
function skipTemplateLiteral(code: string, start: number): number {
  for (let i = start + 1; i < code.length; i += 1) {
    const ch = code[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '`') {
      return i
    }
    if (ch === '$' && code.charCodeAt(i + 1) === 123 /* '{' */) {
      i = skipTemplateExpression(code, i)
    }
  }
  return code.length - 1
}

/**
 * Drop every catch-frame the just-closed brace took out of scope.
 */
function popClosedCatchFrames(
  stack: Array<{ binding: string; depth: number }>,
  depth: number,
): void {
  while (stack.length > 0 && stack[stack.length - 1]!.depth > depth) {
    stack.pop()
  }
}

function adjustDepth(
  code: string,
  startDepth: number,
  stack: Array<{ binding: string; depth: number }>,
): number {
  let depth = startDepth
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]!
    if (ch === "'" || ch === '"') {
      i = skipQuotedString(code, i)
      continue
    }
    if (ch === '`') {
      i = skipTemplateLiteral(code, i)
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      popClosedCatchFrames(stack, depth)
    }
  }
  return depth
}

function stripLineComment(line: string): string {
  let inString = false
  let stringChar = ''
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    const next = line[i + 1]
    if (inString) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === stringChar) {
        inString = false
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = true
      stringChar = ch
      continue
    }
    if (ch === '/' && next === '/') {
      return line.slice(0, i)
    }
  }
  return line
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Which of the two violation kinds the operator already waved through. A kind
 * with no new findings counts as bypassed so the caller can early-return on
 * "both clear".
 */
function resolveCatchBypasses(
  transcript: string | undefined,
  messageFindings: readonly Finding[],
  bindingFindings: readonly BindingFinding[],
): { binding: boolean; message: boolean } {
  const hasMessage = messageFindings.length > 0
  const hasBinding = bindingFindings.length > 0
  return {
    binding:
      !hasBinding ||
      (transcript
        ? bypassPhrasePresent(transcript, BINDING_BYPASS_PHRASE)
        : false),
    message:
      !hasMessage ||
      (transcript ? bypassPhrasePresent(transcript, BYPASS_PHRASE) : false),
  }
}

/**
 * The block body for the findings still standing after bypasses. Each caller
 * list is already filtered, so an empty list means that kind stays quiet.
 */
function buildCatchBlockLines(
  filePath: string,
  messageFindings: readonly Finding[],
  bindingFindings: readonly BindingFinding[],
): string[] {
  const lines: string[] = []
  if (messageFindings.length > 0) {
    const sites = messageFindings
      .map(f => `line ${f.line} \`${f.source}\``)
      .join('; ')
    lines.push(
      verdictLine(
        'block',
        'catch-message-guard',
        `blocked bare \`\${e.message}\` (prints "undefined" for a non-Error throw) - ${filePath}: ${sites}`,
      ),
      `fix: use \`errorMessage(e)\` from \`../_shared/runtime-util.mts\` (bypass response "${BYPASS_PHRASE}", or append \`// ok: catch-message <reason>\` on the line)`,
    )
  }
  if (bindingFindings.length > 0) {
    const sites = bindingFindings
      .map(f => `line ${f.line} \`catch (${f.binding})\``)
      .join('; ')
    lines.push(
      verdictLine(
        'block',
        'catch-message-guard',
        `non-\`e\` catch binding - ${filePath}: ${sites}`,
      ),
      `fix: rename the binding to \`e\` (bypass response "${BINDING_BYPASS_PHRASE}", or append \`// ok: catch-binding <reason>\` on the line)`,
    )
  }
  lines.push('')
  return lines
}

export const check = editGuard((filePath, content, payload) => {
  void content
  if (!isJsOrTs(filePath) || isTestTree(filePath)) {
    return undefined
  }

  const currentText = safeReadFileSync(filePath) ?? ''
  const afterText = resolveEditedText(payload)
  if (afterText === undefined) {
    return undefined
  }

  // Message-quality check — only NEW violations.
  const beforeMessageFindings = findCatchMessageViolations(currentText).map(
    f => `${f.binding}:${f.source}`,
  )
  const beforeMessageSet = new Set(beforeMessageFindings)
  const afterMessageFindings = findCatchMessageViolations(afterText)
  const newMessageFindings = afterMessageFindings.filter(
    f => !beforeMessageSet.has(`${f.binding}:${f.source}`),
  )

  // Binding-name check — only NEW wrong bindings.
  const beforeBindingFindings = findWrongBindings(currentText).map(
    f => `${f.binding}:${f.source}`,
  )
  const beforeBindingSet = new Set(beforeBindingFindings)
  const afterBindingFindings = findWrongBindings(afterText)
  const newBindingFindings = afterBindingFindings.filter(
    f => !beforeBindingSet.has(`${f.binding}:${f.source}`),
  )

  const hasMessage = newMessageFindings.length > 0
  const hasBinding = newBindingFindings.length > 0
  if (!hasMessage && !hasBinding) {
    return undefined
  }

  const bypassed = resolveCatchBypasses(
    payload.transcript_path,
    newMessageFindings,
    newBindingFindings,
  )
  if (bypassed.message && bypassed.binding) {
    return undefined
  }

  const lines = buildCatchBlockLines(
    filePath,
    bypassed.message ? [] : newMessageFindings,
    bypassed.binding ? [] : newBindingFindings,
  )
  return block(lines.join('\n'))
})

export const hook = defineHook({
  bypass: ['catch-message', 'catch-binding-name'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
