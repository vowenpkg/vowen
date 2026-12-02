#!/usr/bin/env node
// Claude Code PreToolUse hook — logger-guard.
//
// Blocks Edit/Write tool calls that would introduce direct calls to
// `process.stderr.write`, `process.stdout.write`, `console.log`,
// `console.error`, `console.warn`, `console.info`, or `console.debug`
// in source files. Exit code 2 makes Claude Code refuse the tool call
// so the diff never lands. The model sees the rejection reason on
// stderr and retries using the lib's logger.
//
// Why this rule:
//
//   The vowen's source code uses `getDefaultLogger()` from
//   `../_shared/runtime-util.mts` for every output. Direct stream
//   writes bypass color/theme handling, indentation tracking, stream
//   redirection in tests, and spinner-counter increments — producing
//   inconsistent output that breaks layout-sensitive workflows.
//
// Scope:
//
//   - Fires only on `Edit` and `Write` tool calls.
//   - Only inspects `.ts` / `.mts` / `.cts` / `.tsx` source files.
//     Hooks, git-hooks, scripts, tests, fixtures, external/vendored
//     code are exempt — see EXEMPT_PATH_PATTERNS.
//   - Lines marked `// oxlint-disable-next-line vowen/no-console-prefer-logger` are exempt.
//
// AST-based detector (acorn-wasm in `_shared/ast/`).
// Replaced the regex implementation that had to compensate for
// string-literal / comment / template-literal false positives via
// `looksLikeDocumentation` heuristics — the parser handles all of
// that intrinsically because it only reaches CallExpression nodes
// for actual calls, not text-shapes that look like calls.
//
// The hook fails OPEN on its own bugs (exit 0 + stderr log) so a bad
// hook deploy can't brick the session.

// Logger-leak detection (the FORBIDDEN_LOGGER_CALLS table + the AST walk) is
// shared with the commit-time scanLoggerLeaks via the gate-free
// _shared/logger-leaks.mts, so the edit-time and commit-time gates agree.
import {
  findLoggerDecoration,
  findLoggerLeaks,
} from '../../../../../../template/base/universal/.git-hooks/_shared/logger-leaks.mts'
import type { LoggerDecoration } from '../../../../../../template/base/universal/.git-hooks/_shared/logger-leaks.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { suppressionCoversLine } from '../_shared/markers.mts'
import { verdictLine } from '../_shared/verdict.mts'

const EXEMPT_PATH_PATTERNS: RegExp[] = [
  /\.claude\/hooks\//,
  /\.git-hooks\//,
  // The dep-0 bootstrap (`bootstrap/vowen.mjs`, `bootstrap/prepare.mts`) is
  // bare by design — it never imports vowen-lib (it's the fetcher that runs
  // before any dep exists), so it must call `console.*` directly. Relocating it
  // out of `scripts/` lost the `scripts/` exemption below; restore it here.
  /(?:^|\/)bootstrap\//,
  /(?:^|\/)scripts\//,
  /\.(?:spec|test)\.(?:cts|m?[jt]s|mts|tsx?)$/,
  /(?:^|\/)tests?\//,
  /(?:^|\/)fixtures\//,
  /(?:^|\/)external\//,
  /(?:^|\/)vendor\//,
  /(?:^|\/)upstream\//,
  // The logger is its own owner — these files implement the Logger
  // class + its browser shim and must call console.* directly.
  /(?:^|\/)src\/logger\//,
]

// The forbidden-call table + AST detector live in the shared
// _shared/logger-leaks.mts (FORBIDDEN_LOGGER_CALLS / findLoggerLeaks), so the
// commit-time scanLoggerLeaks and this edit-time guard use one source.

export function emitBlock(filePath: string, hits: Hit[]): string {
  const first = hits[0]!
  const rest = hits.length > 1 ? `, +${hits.length - 1} more` : ''
  return [
    verdictLine(
      'block',
      'logger-guard',
      'direct stream write - use `getDefaultLogger()` from `../_shared/runtime-util.mts` (color/indent/redirection).',
    ),
    `File: ${filePath} Line ${first.line}: ${first.text}${rest}`,
    `fix: replace \`${first.fullCall}(\` with \`${first.replacement}(\`; one-line opt-out: \`// oxlint-disable-next-line vowen/no-console-prefer-logger\` (or \`vowen/no-direct-stream-write\` for \`process.std{out,err}.write\`).`,
    '',
  ].join('\n')
}

interface Hit {
  line: number
  text: string
  fullCall: string
  replacement: string
}

export function isInScope(filePath: string): boolean {
  if (!filePath) {
    return false
  }
  // Match TypeScript source extensions: .ts, .mts, .cts, and .tsx.
  if (!/\.(?:cts|m?ts|tsx)$/.test(filePath)) {
    return false
  }
  for (let i = 0, { length } = EXEMPT_PATH_PATTERNS; i < length; i += 1) {
    const re = EXEMPT_PATH_PATTERNS[i]!
    if (re.test(filePath)) {
      return false
    }
  }
  return true
}

export function scan(source: string): Hit[] {
  const lines = source.split(/\r?\n/)
  const hits: Hit[] = []
  for (const leak of findLoggerLeaks(source)) {
    // Per-line allow marker, keyed by leak kind so the edit-time guard agrees
    // with the pre-push `scanLoggerLeaks`: `console.*` waives with
    // `// oxlint-disable-next-line vowen/no-console-prefer-logger`, raw `process.std*.write` waives with the
    // more deliberate `// oxlint-disable-next-line vowen/no-direct-stream-write`. The marker sits on
    // the call's own line, or alone on the line above it.
    const rule = leak.fullCall.startsWith('process.')
      ? 'process-stdio'
      : 'console'
    if (suppressionCoversLine(lines, leak.line - 1, rule)) {
      continue
    }
    hits.push({
      line: leak.line,
      text: leak.text,
      fullCall: leak.fullCall,
      replacement: leak.replacement,
    })
  }
  hits.sort((a, b) => a.line - b.line)
  return hits
}

// Decoration applies more broadly than the console-leak rule: scripts/ and
// .claude/hooks/ legitimately call console in a few spots, hence exempt above
// but must NOT hand-roll logger prefixes. So decoration has its own, narrower
// exempt set — external/vendored code, test files (which build expected-output
// fixtures with glyphs), and the logger's own implementation.
const DECORATION_EXEMPT_PATTERNS: RegExp[] = [
  /(?:^|\/)external\//,
  /(?:^|\/)vendor\//,
  /(?:^|\/)upstream\//,
  /(?:^|\/)fixtures\//,
  /(?:^|\/)src\/logger\//,
  /\.(?:spec|test)\.(?:cts|m?[jt]s|mts|tsx?)$/,
]

export function isInDecorationScope(filePath: string): boolean {
  // Same extension gate as isInScope: only .ts, .mts, .cts, and .tsx files.
  if (!filePath || !/\.(?:cts|m?ts|tsx)$/.test(filePath)) {
    return false
  }
  for (let i = 0, { length } = DECORATION_EXEMPT_PATTERNS; i < length; i += 1) {
    if (DECORATION_EXEMPT_PATTERNS[i]!.test(filePath)) {
      return false
    }
  }
  return true
}

export function scanDecoration(source: string): LoggerDecoration[] {
  const lines = source.split(/\r?\n/)
  const out: LoggerDecoration[] = []
  for (const deco of findLoggerDecoration(source)) {
    if (suppressionCoversLine(lines, deco.line - 1, 'logger-decoration')) {
      continue
    }
    out.push(deco)
  }
  return out
}

export function emitDecorationBlock(
  filePath: string,
  decos: readonly LoggerDecoration[],
): string {
  const first = decos[0]!
  const rest = decos.length > 1 ? `, +${decos.length - 1} more` : ''
  let fix: string
  if (first.kind === 'glyph') {
    /* c8 ignore next - glyph is always a GLYPH_OWNER key so ownerMethod is always defined */
    fix = `drop the \`${first.glyph}\` and call \`logger.${first.ownerMethod ?? 'fail'}(...)\` (the method renders the glyph)`
  } else if (first.kind === 'indent') {
    fix =
      'wrap items in `logger.group()`/`logger.groupEnd()` (or `logger.substep()`) - drop the leading spaces'
  } else {
    fix = 'use `logger.substep(...)` - drop the leading bullet'
  }
  return [
    verdictLine(
      'block',
      'logger-guard',
      'hand-rolled logger decoration - the method owns its glyph; group()/substep() own indentation.',
    ),
    `File: ${filePath} Line ${first.line}: ${first.text}${rest}`,
    `fix: ${fix}. One-line opt-out: \`// oxlint-disable-next-line vowen/no-logger-newline-literal\`.`,
    '',
  ].join('\n')
}

export const check = editGuard(
  (filePath, content) => {
    const source = content ?? ''
    if (!source) {
      return undefined
    }
    const blocks: string[] = []
    if (isInScope(filePath)) {
      const hits = scan(source)
      if (hits.length > 0) {
        blocks.push(emitBlock(filePath, hits))
      }
    }
    if (isInDecorationScope(filePath)) {
      const decos = scanDecoration(source)
      if (decos.length > 0) {
        blocks.push(emitDecorationBlock(filePath, decos))
      }
    }
    if (blocks.length === 0) {
      return undefined
    }
    return block(blocks.join('\n'))
  },
  { vowenOnly: true },
)

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
