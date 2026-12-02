/*
 * @file Encourage the canonical Windows-tolerance test helpers when a repo has
 *   opted in by carrying `test/vowen/_shared/` (synced from
 *   `vowen/template/test/vowen/_shared/`). The `_shared/` prefix
 *   tells vitest's `test/**\/*.test.*` include pattern (and any grep-based
 *   walker) that the contents are scaffolding, not tests. The three modules:
 *
 *   - `platform.mts` — `isWin32`, `NATIVE_PATH_SEP`, `windowsExe(name)`, and a
 *     `normalizePath` re-export.
 *   - `timing.mts` — `tolerantTimeout(ms)` / `tolerantSleep(ms)` (5× on Windows),
 *     `minTimerQuantum(ms)`, `TIMEOUT_MULTIPLIER`, `MIN_TIMER_QUANTUM_MS`.
 *   - `tags.mts` — `taggedFlaky` / `taggedWindows` / `taggedUnix` title-prefix
 *     helpers. This rule is **opt-in by directory presence**. Repos without
 *     `test/vowen/_shared/` see no warnings — pulling in the sync turns the
 *     rule on. That avoids the chicken-and-egg problem of syncing a rule to a
 *     repo before its scaffolding catches up. Flags (only when
 *     `test/vowen/_shared/` exists at a walk-up ancestor):
 *
 *   1. `setTimeout(<cb>, N)` with `N ≤ 200` in a test file — small-delay sleeps
 *      are exactly the pattern that flakes on Windows. Suggest
 *      `tolerantSleep(N)` (settle/await shape) or `minTimerQuantum(N)`
 *      hard-quantum shape, from `test/vowen/_shared/lib/timing.mts`.
 *   2. `it.skipIf(isWin32())(...)` / `describe.skipIf(isWin32())(...)` — replace with the
 *      named `itUnixOnly` / `describeUnixOnly` wrapper from the per-repo
 *      `test/util/skip-helpers.mts`.
 *   3. `it.skipIf(!isWin32())(...)` / `describe.skipIf(!isWin32())(...)` — same,
 *      but `itWindowsOnly` / `describeWindowsOnly`. Both the call form
 *      `isWin32()` and the bare reference `isWin32` match in (2) and (3).
 *   4. Per-test timeout literal `≥ 5000` in the third positional arg of `it(...)`
 *      / `test(...)` — suggest `tolerantTimeout(N)` so the Windows leg gets the
 *      multiplier. Per-line opt-out: `// oxlint-disable-next-line vowen/prefer-windows-test-helpers`
 *      or `// oxlint-disable-next-line vowen/prefer-windows-test-helpers`.
 */
import { suppressionWaives } from '../../../../packages/ai/catalog/hooks/vowen/_shared/suppression-rules.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { markerOnlyLineAllows } from '../../lib/comment/markers.mts'
import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// Vowen helpers live under `test/vowen/_shared/lib/` (synced from
// vowen/template). A repo opts in by having that directory
// present — `_shared/` instantly signals "no tests in here, just scaffolding"
// so vitest's `test/**/*.test.*` include pattern won't pick anything up.
// The sync is atomic: if `lib/` exists, the full module set is there too,
// so a single directory-existence check suffices.
const HELPER_DIR_PATH = 'test/vowen/_shared/lib'

const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?[jt]sx?$/
const SMALL_SLEEP_MAX_MS = 200
const LONG_TIMEOUT_MIN_MS = 5000

// Cache the opt-in result per ancestor directory so we don't re-stat for
// every test file. The sync is atomic: if the helper directory exists at
// any walk-up ancestor, the full module set is there too.
const helperFileCache = new Map<string, boolean>()

function findHelperFile(testFilePath: string): boolean {
  let dir = path.dirname(testFilePath)
  const seen: string[] = []
  while (true) {
    seen.push(dir)
    if (helperFileCache.has(dir)) {
      const cached = helperFileCache.get(dir)!
      for (let i = 0, { length } = seen; i < length; i += 1) {
        const d = seen[i]!
        helperFileCache.set(d, cached)
      }
      return cached
    }
    if (existsSync(path.join(dir, HELPER_DIR_PATH))) {
      for (let i = 0, { length } = seen; i < length; i += 1) {
        const d = seen[i]!
        helperFileCache.set(d, true)
      }
      return true
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      for (let i = 0, { length } = seen; i < length; i += 1) {
        const d = seen[i]!
        helperFileCache.set(d, false)
      }
      return false
    }
    dir = parent
  }
}

function isLineMarkered(line: string): boolean {
  return suppressionWaives(line, 'vowen/prefer-windows-test-helpers')
}

/**
 * True for either shape a test file uses to name the Windows predicate: the
 * call `isWin32()` or the bare reference `isWin32`. The helper is a function,
 * so the call is the common form and matching only the bare identifier missed
 * every real call site.
 */
function isWin32Reference(node: AstNode): boolean {
  if (node?.type === 'Identifier') {
    return node.name === 'isWin32'
  }
  if (node?.type === 'CallExpression') {
    return node.callee?.type === 'Identifier' && node.callee.name === 'isWin32'
  }
  return false
}

/**
 * `setTimeout(cb, N)` with `0 < N <= 200` — small-delay sleeps are exactly the
 * pattern that flakes on Windows.
 */
function reportSmallSleepDelay(
  node: AstNode<'CallExpression'>,
  callee: AstNode,
  context: RuleContext,
): void {
  if (
    callee.type !== 'Identifier' ||
    callee.name !== 'setTimeout' ||
    !Array.isArray(node.arguments) ||
    node.arguments.length < 2
  ) {
    return
  }
  const delay = node.arguments[1]
  if (
    delay &&
    delay.type === 'Literal' &&
    typeof delay.value === 'number' &&
    delay.value > 0 &&
    delay.value <= SMALL_SLEEP_MAX_MS
  ) {
    context.report({
      node: delay,
      messageId: 'smallSleep',
      data: { ms: String(delay.value) },
    })
  }
}

/**
 * Name the message for a `skipIf` condition: `isWin32()` skips Windows,
 * `!isWin32()` skips everything else. Anything else is not this rule's shape.
 */
function resolveSkipIfWindowsMessageId(arg: AstNode): string | undefined {
  if (isWin32Reference(arg)) {
    return 'skipIfWindows'
  }
  if (
    arg?.type === 'UnaryExpression' &&
    arg.operator === '!' &&
    isWin32Reference(arg.argument)
  ) {
    return 'skipIfNotWindows'
  }
  return undefined
}

/**
 * `it.skipIf(isWin32())` / `describe.skipIf(!isWin32)` and friends — the named
 * `itUnixOnly` / `itWindowsOnly` wrappers carry the skip reason instead.
 */
function reportWindowsSkipIf(
  node: AstNode<'CallExpression'>,
  callee: AstNode,
  context: RuleContext,
): void {
  if (
    callee.type !== 'MemberExpression' ||
    callee.property?.type !== 'Identifier' ||
    callee.property.name !== 'skipIf' ||
    callee.object?.type !== 'Identifier' ||
    (callee.object.name !== 'describe' &&
      callee.object.name !== 'it' &&
      callee.object.name !== 'test') ||
    !Array.isArray(node.arguments) ||
    node.arguments.length !== 1
  ) {
    return
  }
  const messageId = resolveSkipIfWindowsMessageId(node.arguments[0]!)
  if (messageId) {
    context.report({ node, messageId })
  }
}

/**
 * `it(name, fn, NNN)` / `test(name, fn, NNN)` per-test timeout literal. Flag at
 * `NNN >= 5000`: anything below that is reasonable as-is on Unix, and >= 5s
 * says the author already widened for Windows.
 */
function reportLongTestTimeout(
  node: AstNode<'CallExpression'>,
  callee: AstNode,
  context: RuleContext,
): void {
  if (
    callee.type !== 'Identifier' ||
    (callee.name !== 'it' && callee.name !== 'test') ||
    !Array.isArray(node.arguments) ||
    node.arguments.length < 3
  ) {
    return
  }
  const timeout = node.arguments[2]
  if (
    timeout &&
    timeout.type === 'Literal' &&
    typeof timeout.value === 'number' &&
    timeout.value >= LONG_TIMEOUT_MIN_MS
  ) {
    context.report({
      node: timeout,
      messageId: 'longTimeout',
      data: { ms: String(timeout.value) },
    })
  }
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Use the Windows-tolerance test helpers from `test/vowen/_shared/` instead of raw `setTimeout`, `skipIf(isWin32())`, or long per-test timeout literals. Rule is silent when the helper directory does not exist.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: false,
    messages: {
      smallSleep:
        '`setTimeout(_, {{ms}})` round-trips on Windows; use `tolerantSleep({{ms}})` / `minTimerQuantum({{ms}})`.',
      skipIfWindows:
        'Use `itUnixOnly` / `describeUnixOnly` from test/util/skip-helpers.mts to carry the skip reason.',
      skipIfNotWindows:
        'Use `itWindowsOnly` / `describeWindowsOnly` from test/util/skip-helpers.mts.',
      longTimeout:
        'Use `tolerantTimeout({{ms}})` from test/vowen/_shared/lib/timing.mts for a Windows multiplier.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename: string = context.getFilename
      ? context.getFilename()
      : (context.filename ?? '')
    // Only fire on test files.
    if (!TEST_FILE_RE.test(filename)) {
      return {}
    }
    // Only fire when the repo opted in by providing the helpers file.
    if (!findHelperFile(filename)) {
      return {}
    }
    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    const lines: string[] = sourceCode.lines ?? []

    function lineFor(node: AstNode): string {
      const idx = (node.loc?.start?.line ?? 1) - 1
      return lines[idx] ?? ''
    }

    function lineAbove(node: AstNode): string {
      const idx = (node.loc?.start?.line ?? 1) - 2
      return lines[idx] ?? ''
    }

    return {
      CallExpression(node: AstNode<'CallExpression'>) {
        if (
          isLineMarkered(lineFor(node)) ||
          markerOnlyLineAllows(lineAbove(node), 'raw-windows-test')
        ) {
          return
        }
        const callee = node.callee
        if (!callee) {
          return
        }
        reportSmallSleepDelay(node, callee, context)
        reportWindowsSkipIf(node, callee, context)
        reportLongTestTimeout(node, callee, context)
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
