/**
 * @file Passes 12–16 deterministic `--fix` codemods for safe authored-source
 *   laws: Buffer/Path/Signal normalization, allocation-free
 *   trim/Set/Math/Object simplifications, TypeScript redundant
 *   assertion/constraint/modifier cleanup, and redundant `await` removal.
 */

import type { TextEdit } from './source-invariants-fix-helpers.mts'
import { collectPass17To21Edits } from './source-invariants-fix-pass17.mts'
import { isOffsetInNonCode } from './source-lexer.mts'
import type { LexedSource } from './source-lexer.mts'

const BUFFER_FROM_EMPTY_RE = /\bBuffer\.from\s*\(\s*['"]['"]\s*\)/gu
const PATH_JOIN_EMPTY_RE = /\bpath\.(?:posix\.|win32\.)?join\s*\(\s*\)/gu
const PATH_RESOLVE_EMPTY_RE = /\bpath\.(?:posix\.|win32\.)?resolve\s*\(\s*\)/gu
const PATH_JOIN_EMPTY_STR_RE =
  /\bpath\.(?:posix\.|win32\.)?join\s*\(\s*['"]['"]\s*\)/gu
const KILL_MAGIC_SIGKILL_RE = /\.kill\s*\(\s*9\s*\)/gu
const STRING_TRIM_TWICE_RE = /\.trim\s*\(\s*\)\.trim(?:Start|End)?\s*\(\s*\)/gu
const OBJECT_ASSIGN_EMPTY_EMPTY_RE =
  /\bObject\.assign\s*\(\s*\{\s*\}\s*,\s*\{\s*\}\s*\)/gu
const NEW_SET_SPREAD_RE =
  /\bnew\s+Set\s*\(\s*\[\s*\.\.\.\s*([A-Za-z_$][\w$]*)\s*\]\s*\)/gu
const MATH_ABS_DOUBLE_RE =
  /\bMath\.abs\s*\(\s*Math\.abs\s*\(\s*([^()\n]+?)\s*\)\s*\)/gu
const TS_UNNECESSARY_CONSTRAINT_RE =
  /<([A-Za-z_$][\w$]*)\s+extends\s+(?:any|unknown)\s*>/gu
const TS_AS_SAME_PRIMITIVE_RE =
  /(?<=["'])\s+as\s+string\b|\b(\d+)\s+as\s+number\b|\b(true|false)\s+as\s+boolean\b/gu
const TS_REDUNDANT_UNION_DUP_RE =
  /\b(string|number|boolean|null|undefined|unknown|void)\s*\|\s*\1\b/gu
const TS_DUP_READONLY_RE = /\breadonly\s+readonly\b/gu
const DOUBLE_AWAIT_RE = /\bawait\s+await\b/gu
const AWAIT_PRIMITIVE_LITERAL_RE =
  /\bawait\s+(['"][^'"\n]*['"]|\d+|true|false|null|undefined)\b/gu

function collectEdit(
  lexed: LexedSource,
  edits: TextEdit[],
  re: RegExp,
  rule: TextEdit['rule'],
  useStrings: boolean,
  allowStringStart: boolean,
  buildReplacement: (match: RegExpExecArray) => string,
): void {
  const haystack = useStrings ? lexed.codeWithStrings : lexed.codeText
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(haystack)) !== null) {
    const start = match.index
    if (!allowStringStart && isOffsetInNonCode(lexed.nonCodeSpans, start)) {
      continue
    }
    edits.push({
      start,
      end: start + match[0].length,
      replacement: buildReplacement(match),
      rule,
    })
  }
}

export function collectPass12To16Edits(
  lexed: LexedSource,
  edits: TextEdit[],
): void {
  collectEdit(
    lexed,
    edits,
    BUFFER_FROM_EMPTY_RE,
    'no-buffer-from-empty-string',
    true,
    false,
    () => 'Buffer.alloc(0)',
  )
  collectEdit(
    lexed,
    edits,
    PATH_JOIN_EMPTY_RE,
    'no-path-join-empty-only',
    false,
    false,
    () => "'.'",
  )
  collectEdit(
    lexed,
    edits,
    PATH_RESOLVE_EMPTY_RE,
    'no-path-resolve-empty-only',
    false,
    false,
    () => 'process.cwd()',
  )
  collectEdit(
    lexed,
    edits,
    PATH_JOIN_EMPTY_STR_RE,
    'no-path-join-empty-string-only',
    true,
    false,
    () => "'.'",
  )
  collectEdit(
    lexed,
    edits,
    KILL_MAGIC_SIGKILL_RE,
    'no-process-kill-magic-sigkill',
    false,
    false,
    () => ".kill('SIGKILL')",
  )
  collectEdit(
    lexed,
    edits,
    STRING_TRIM_TWICE_RE,
    'no-string-trim-twice',
    false,
    false,
    () => '.trim()',
  )
  collectEdit(
    lexed,
    edits,
    OBJECT_ASSIGN_EMPTY_EMPTY_RE,
    'no-object-assign-empty-empty',
    false,
    false,
    () => '{}',
  )
  collectEdit(
    lexed,
    edits,
    NEW_SET_SPREAD_RE,
    'no-new-set-redundant-spread',
    false,
    false,
    m => `new Set(${m[1]!})`,
  )
  collectEdit(
    lexed,
    edits,
    MATH_ABS_DOUBLE_RE,
    'no-math-abs-double-call',
    false,
    false,
    m => `Math.abs(${m[1]!})`,
  )
  collectEdit(
    lexed,
    edits,
    TS_UNNECESSARY_CONSTRAINT_RE,
    'no-ts-unnecessary-type-constraint',
    false,
    false,
    m => `<${m[1]!}>`,
  )
  collectEdit(
    lexed,
    edits,
    TS_AS_SAME_PRIMITIVE_RE,
    'no-ts-as-same-primitive',
    true,
    false,
    m => m[1] ?? m[2] ?? '',
  )
  collectEdit(
    lexed,
    edits,
    TS_REDUNDANT_UNION_DUP_RE,
    'no-ts-redundant-type-union-dup',
    false,
    false,
    m => m[1]!,
  )
  collectEdit(
    lexed,
    edits,
    TS_DUP_READONLY_RE,
    'no-ts-duplicate-readonly-modifier',
    false,
    false,
    () => 'readonly',
  )
  collectEdit(
    lexed,
    edits,
    DOUBLE_AWAIT_RE,
    'no-double-await',
    false,
    false,
    () => 'await',
  )
  collectEdit(
    lexed,
    edits,
    AWAIT_PRIMITIVE_LITERAL_RE,
    'no-await-non-async-literal',
    true,
    false,
    m => m[1]!,
  )
  collectPass17To21Edits(lexed, edits)
}
