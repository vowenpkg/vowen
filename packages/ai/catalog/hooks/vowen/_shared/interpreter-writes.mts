// Detection for a Bash command that authors a tracked file through an
// embedded interpreter rather than through a shell redirect.
//
// `extractBashWriteDestinations` in vowen-fork.mts covers the shell's own
// write shapes: `>`, `>>`, `tee`, `cp`, `mv`, `install`. It cannot cover a
// program that opens the file itself:
//
//   python3 - <<'PY'
//   pathlib.Path('.config/repo/thing.json').write_text(...)
//   PY
//
// To the shell that is one process with no redirect, so every content guard
// that watches Edit/Write/MultiEdit is bypassed. That is not hypothetical:
// a `.config/repo/git-authors.json` was authored exactly this way and
// no-new-config-guard, which exists to refuse that file, never saw it.
//
// The fix is not to outlaw Bash. It is to route file authoring through the
// Write tool, which every content guard already watches.

/**
 * The interpreters that can be handed a program inline, via a heredoc or a
 * `-c`/`-e` flag, and write a file from it.
 */
const INLINE_INTERPRETERS: readonly string[] = [
  'node',
  'perl',
  'php',
  'python',
  'python3',
  'ruby',
]

// A write call, in any of the interpreter families above. Matching the CALL
// rather than the interpreter alone keeps a read-only one-liner - by far the
// most common use - out of the guard's way.
//
// Broken down, in alternation order. Line comments, not JSDoc: oxfmt rewraps
// JSDoc prose and collapses the column layout.
//
//   \b                             a word boundary, so an identifier merely
//                                  ending in one of these names misses
//   write_text                     python pathlib: Path(p).write_text(s)
//   writeFileSync | writeFile      node fs, write family, sync + callback
//   appendFileSync | appendFile    node fs, append family
//   open\s*\(                      the open builtin: python, perl, C
//     [^)]*                        skips the path argument, any expression
//     ['"](?:>{1,2}|[waxr]\+?)['"] the MODE. Perl spells it `>`/`>>`; python
//                                  w/a/x/r with optional `+`. Read-only `'r'`
//                                  alone is deliberately absent.
//   File\.write | IO\.write        ruby
//   file_put_contents              php, the one-shot writer
//   fopen\s*\([^)]*['"][wa]        php fopen, write or append mode
const WRITE_CALL_RE =
  /\b(?:write_text|writeFileSync|writeFile|appendFileSync|appendFile|open\s*\([^)]*['"](?:>{1,2}|[waxr]\+?)['"]|File\.write|IO\.write|file_put_contents|fopen\s*\([^)]*['"][wa])/

/**
 * Whether `command` hands an inline program to an interpreter at all.
 *
 * Two shapes: a heredoc (`python3 - <<'PY'`, `node <<EOF`) and an inline
 * program flag (`python3 -c '…'`, `perl -e '…'`).
 */
export function hasInlineInterpreterProgram(command: string): boolean {
  for (let i = 0, { length } = INLINE_INTERPRETERS; i < length; i += 1) {
    const name = INLINE_INTERPRETERS[i]!
    const heredoc = new RegExp(`\\b${name}\\b[^\\n|;&]*<<`)
    const inlineFlag = new RegExp(`\\b${name}\\b[^\\n|;&]*\\s-{1,2}[ce]\\b`)
    if (heredoc.test(command) || inlineFlag.test(command)) {
      return true
    }
  }
  return false
}

/**
 * Whether `command` runs an inline interpreter program that writes a file.
 *
 * Both halves are required. An inline program that only reads (parsing JSON
 * to print a field, the reason most of these are written) is untouched, and
 * a write call named in ordinary prose is not a command.
 */
export function writesFileViaInterpreter(command: string): boolean {
  return hasInlineInterpreterProgram(command) && WRITE_CALL_RE.test(command)
}

/**
 * The block text. Names the tool that should have authored the file, because
 * the point is not "Bash is forbidden" - it is that the Write tool is what
 * every content guard watches.
 */
export function emitInterpreterWriteBlock(): string {
  return [
    'bash-file-write-guard: this authors a file through an inline interpreter, which no content guard can see.',
    'saw: a heredoc or -c program calling a write function; wanted the Write tool, which the guards watch.',
    'fix: write the file with the Write tool. Keep Bash for reads, builds, and generated output outside the tracked tree.',
  ].join('\n')
}
