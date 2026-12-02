#!/usr/bin/env node
// Claude Code PreToolUse(Bash) hook — bash-file-write-guard.
//
// Refuses to author a file through an inline interpreter program, and names
// the Write tool instead.
//
// Every content guard in this tree watches Edit, Write, and MultiEdit. The
// shell's own write shapes are covered too, because vowen-fork's
// `extractBashWriteDestinations` reads `>`, `>>`, `tee`, `cp`, and `mv`. What
// nothing covered is a program that opens the file itself:
//
//   python3 - <<'PY'
//   pathlib.Path('.config/repo/git-authors.json').write_text(...)
//   PY
//
// To the shell that is one process with no redirect and no destination
// token, so the whole content-guard layer is bypassed. Not hypothetical: the
// file above was authored exactly that way, and no-new-config-guard — which
// exists to refuse a new `.config/*.json` — never saw it, because its matcher
// is Edit/Write/MultiEdit.
//
// Bash is not the problem and is not outlawed here. Reads, builds, and
// generated output are untouched. The rule is narrow: the thing that AUTHORS
// a file is the Write tool, because that is the surface the guards watch.
//
// Exit: 0 — no inline write; 2 — block, naming the Write tool.

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'

import {
  emitInterpreterWriteBlock,
  writesFileViaInterpreter,
} from '../_shared/interpreter-writes.mts'

import type { GuardResult } from '../_shared/guard.mts'

export function bashFileWriteVerdict(command: string): GuardResult | undefined {
  if (!writesFileViaInterpreter(command)) {
    return undefined
  }
  return block(emitInterpreterWriteBlock())
}

export const bashCheck = bashGuard(command => bashFileWriteVerdict(command))

export const hook = defineHook({
  bypassOptional: true,
  check: bashCheck,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
