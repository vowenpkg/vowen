/*
 * @file Claude Code PreToolUse hook — claude-md-size-guard.
 *
 * Blocks Edit/Write tool calls that would push CLAUDE.md above the
 * 40KB whole-file size cap. The cap measures the ENTIRE post-edit
 * file, not just the vowen-canonical block — vowen content + per-repo
 * content both count.
 *
 * Why a whole-file cap: every byte in CLAUDE.md is load-bearing
 * in-context tokens for every Claude session opened in the repo, AND
 * vowen content is duplicated across ~12 socket-* repos. The 40KB
 * ceiling forces ruthless reference-deferral: each rule states the
 * invariant + a one-line "Why" + a link to docs/vowen/agents.md/<topic>.md
 * for the full pattern catalog. Detail goes in the linked doc.
 *
 * What the hook does:
 *   1. Fires only on Edit/Write tool calls targeting a CLAUDE.md.
 *   2. Computes the post-edit text (Write: content; Edit: splice).
 *   3. If the whole file exceeds the cap, exits 2 with a stderr message
 *      naming the size, the cap, and the canonical remediation. An edit
 *      that SHRINKS an already-over-cap file passes: blocking those would
 *      trap the file over the cap with no way back under.
 *
 * Cap policy:
 *   - Default: 40 KB (40_960 bytes). Override per-repo via env
 *     `CLAUDE_MD_BYTES`. Legacy `CLAUDE_MD_VOWEN_BLOCK_BYTES` is read
 *     as a fallback so existing per-repo overrides don't break.
 *
 * Hook contract:
 *   - Reads Claude Code's PreToolUse JSON from stdin.
 *   - Operates on `tool_input.new_string` (Edit) or `tool_input.content`
 *     (Write). When an Edit is a partial replacement we read the on-
 *     disk file and apply the diff in-memory. If we can't reliably
 *     compute, ambiguous Edit, we fail open.
 */

import { existsSync, readFileSync } from 'node:fs'
import process from 'node:process'

import {
  buffered,
  CODEX_PROJECT_DOC_MAX_BYTES,
} from '../../../../../../.vowen/scripts/ai/client-limits.mts'
import {
  block,
  defineHook,
  editGuard,
  notify,
  runHook,
} from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'
import { normalizePath } from '../_shared/normalize-path.mts'

// Codex truncates a project doc past DEFAULT_PROJECT_DOC_MAX_BYTES, which its
// source sets to 32 KiB and uses as AGENTS_MD_MAX_BYTES
// (codex-rs/config/src/config_toml.rs, codex-rs/core/src/config/mod.rs). Past
// that the tail is silently dropped: the rules are still in the file and no
// longer reach the agent. The former 40 KiB cap sat 8 KiB ABOVE that line, so a
// CLAUDE.md this guard accepted could already be truncated for a Codex reader.
// Both the buffer and the client limit come from the one shared module, so this
// cap cannot drift from the ceilings the skill gates derive the same way.
const DEFAULT_CAP_BYTES = buffered(CODEX_PROJECT_DOC_MAX_BYTES)

/**
 * Compute the post-edit text. For Write, that's just `content`. For Edit,
 * splice the on-disk file: replace `old_string` with `new_string` once. If the
 * on-disk file isn't readable or `old_string` doesn't match exactly, return
 * undefined, caller fails open.
 */
export interface PostEditTextOptions {
  content?: string | undefined
  newString?: string | undefined
  oldString?: string | undefined
}

export function computePostEditText(
  toolName: string,
  filePath: string,
  options?: PostEditTextOptions | undefined,
): string | undefined {
  const { content, newString, oldString } = {
    __proto__: null,
    ...options,
  } as PostEditTextOptions
  if (toolName === 'Write') {
    return content
  }
  if (toolName !== 'Edit') {
    return undefined
  }
  if (!existsSync(filePath)) {
    // First Edit on a new file is essentially a Write; treat
    // new_string as the full content.
    return newString
  }
  if (oldString === undefined || newString === undefined) {
    return undefined
  }
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
  const idx = raw.indexOf(oldString)
  if (idx === -1) {
    return undefined
  }
  return raw.slice(0, idx) + newString + raw.slice(idx + oldString.length)
}

export function buildBlockMessage(
  filePath: string,
  fileBytes: number,
  capBytes: number,
): string {
  return [
    verdictLine(
      'block',
      'claude-md-size-guard',
      `${filePath} is too large - ${fileBytes} bytes is over the ${capBytes}-byte whole-file cap by ${fileBytes - capBytes}.`,
    ),
    'fix: move detail to docs/vowen/agents.md/<topic>.md and link it from the rule bullet.',
    '',
  ].join('\n')
}

export function buildNudgeMessage(
  filePath: string,
  fileBytes: number,
  capBytes: number,
): string {
  return [
    verdictLine(
      'warn',
      'claude-md-size-guard',
      `${filePath} is ${fileBytes} bytes, ${fileBytes - capBytes} over the ${capBytes}-byte ratchet but still inside the client buffer.`,
    ),
    'fix: move detail to docs/vowen/agents.md/<topic>.md and link it from the rule bullet.',
    '',
  ].join('\n')
}

export function getCap(): number {
  const env =
    process.env['CLAUDE_MD_BYTES'] ?? process.env['CLAUDE_MD_VOWEN_BLOCK_BYTES']
  if (!env) {
    return DEFAULT_CAP_BYTES
  }
  const n = Number.parseInt(env, 10)
  if (!Number.isFinite(n) || n <= 0) {
    return DEFAULT_CAP_BYTES
  }
  return n
}

export function isClaudeMd(filePath: string | undefined): boolean {
  if (!filePath) {
    return false
  }
  /* c8 ignore next */
  const base = normalizePath(filePath).split('/').pop() ?? ''
  return base === 'AGENTS.md'
}

export const check = editGuard((filePath, content, payload) => {
  if (!isClaudeMd(filePath)) {
    return undefined
  }
  const toolName = payload.tool_name!
  // editGuard's `content` arg already resolves to `content` (Write) or
  // `new_string` (Edit). computePostEditText reads newString only on the
  // Edit branch and content only on the Write branch, so passing the same
  // resolved value to both slots is correct for each tool.
  const oldString = payload.tool_input?.old_string
  const postEdit = computePostEditText(toolName, filePath, {
    content,
    newString: content,
    oldString: typeof oldString === 'string' ? oldString : undefined,
  })
  if (postEdit === undefined) {
    // Fail open — couldn't compute post-edit text reliably.
    return undefined
  }
  const cap = getCap()
  const size = Buffer.byteLength(postEdit, 'utf8')
  if (size <= cap) {
    return undefined
  }
  // An over-cap file can only get back under by being edited, so blocking
  // every edit while over traps it there. Admit anything that shrinks it.
  const priorSize = existsSync(filePath)
    ? Buffer.byteLength(readFileSync(filePath, 'utf8'), 'utf8')
    : 0
  if (priorSize > cap && size < priorSize) {
    return undefined
  }
  // Past the client limit Codex truncates; below it the file still reads.
  if (size <= CODEX_PROJECT_DOC_MAX_BYTES) {
    return notify(buildNudgeMessage(filePath, size, cap))
  }
  return block(buildBlockMessage(filePath, size, CODEX_PROJECT_DOC_MAX_BYTES))
})

export const hook = defineHook({
  bypass: ['claude-md-size'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
