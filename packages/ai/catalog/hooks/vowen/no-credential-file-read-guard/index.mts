#!/usr/bin/env node
// Claude Code PreToolUse hook — no-credential-file-read-guard.
//
// Blocks a Bash command that prints a CREDENTIAL to stdout — whether it reads a
// known credential file, or runs a command whose output IS a credential.
//
// THE GAP THIS CLOSES, MEASURED. The vowen already gates secrets three ways:
// `secret-content-guard` on Write/Edit, `token-guard` on a Bash command line,
// and the commit-time scan. All three inspect text the agent SUPPLIES. None
// inspects what a command will EMIT. So `head -c 300 ~/.config/opencode/
// service.json` passed every gate — it carries no secret, it only causes one to
// be printed — and a live service password landed in a session transcript.
//
// Output is the leak surface these guards were missing. A transcript is
// long-lived, replayed into context, and often shipped to a provider, so a
// secret printed once is a secret disclosed.
//
// Scope is deliberately narrow, because a broad "no reading files" rule would
// be bypassed on reflex: a READ-TO-STDOUT tool aimed at a path that is a
// credential store by convention. Reading such a file INTO a variable is
// untouched (`PW=$(python3 -c ...)`), which is the correct way to use one.
//
// Reading a credential INTO a variable is untouched in both halves
// (`PW=$(python3 -c ...)`, `KEY=$(node …api-key-helper.mjs)`): capturing is how
// a credential is correctly used, printing is the disclosure.
//
// Bypass: `Allow credential-file-read bypass` typed verbatim in a recent user
// turn — for deliberately rotating or inspecting a credential.

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'

/**
 * Commands whose whole purpose is to put a file's bytes on stdout.
 *
 * A tool that TRANSFORMS a file (`grep`, `jq`) is excluded on purpose: those
 * are how an operator checks a credential exists without printing it, and
 * blocking them would push people toward `cat`.
 */
export const READ_TO_STDOUT_BINARIES: readonly string[] = [
  'bat',
  'cat',
  'head',
  'less',
  'more',
  'od',
  'strings',
  'tail',
  'xxd',
]

/**
 * Path shapes that hold credentials by convention.
 *
 * Names, not contents: the guard runs BEFORE the command, so the bytes are not
 * available to inspect. That makes this a list of conventions, and a
 * convention list is only ever approximately complete — it is a backstop for
 * the obvious cases, not a proof of containment.
 */
export const CREDENTIAL_PATH_PATTERNS: readonly RegExp[] = [
  // OpenCode's local service password, the file this guard was written for.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)service\.json$/,
  // npm/yarn auth, git credentials, netrc.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)\.?(?:git-credentials|netrc|npmrc)$/,
  // Dotenv in any variant.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)\.env(?:\.[\w-]+)?$/,
  // Private keys and certificates.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /\.(?:key|p12|pem|pfx)$|(?:^|\/)id_(?:ecdsa|ed25519|rsa)$/,
  // Generic credential stores.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /(?:^|\/)(?:auth\.json|credentials|secrets?\.(?:json|ya?ml)|token\.json)$/,
]

/**
 * Commands whose STDOUT is itself a credential.
 *
 * The file list above assumes the secret is at rest in a path. These emit one
 * on demand and touch no such path, so a name-based check never sees them.
 *
 * MEASURED, and it is why this list exists: an agent debugging the balancer ran
 * `node .vowen/scripts/ai/balancer/api-key-helper.mjs` and printed 200 bytes of
 * its output to diagnose an exit code. That output IS the Anthropic key by
 * contract, so a live key landed in the transcript and had to be rotated. Every
 * gate passed: the command carries no secret, names no credential path, and
 * reads no keychain CLI. It only causes a secret to be printed.
 */
export const CREDENTIAL_EMITTING_PATTERNS: readonly RegExp[] = [
  // The vowen's own key helpers. Claude Code takes their stdout verbatim as the
  // API key, which is exactly what makes echoing them a disclosure.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /[\w-]*api-key-helper(?:\.\w+)?\b/,
  // Host CLIs that mint or reveal a token on stdout.
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /\bgh\s+auth\s+token\b/,
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /\bop\s+read\b/,
  // oxlint-disable-next-line vowen/require-regex-comment -- described above
  /\baws\s+configure\s+get\s+\w*secret\w*/,
]

/**
 * Command substitutions and backtick spans, whose output is captured rather
 * than printed.
 */
// oxlint-disable-next-line vowen/require-regex-comment -- described above
const CAPTURED_SPAN_RE = /\$\([\s\S]*?\)|`[\s\S]*?`/g

/**
 * The credential-emitting command this shell line would PRINT, if any.
 *
 * Capturing spans are removed before matching, so `KEY=$(… api-key-helper.mjs)`
 * is untouched. That is the same allowance the file rules make for reading into
 * a variable, and for the same reason: capturing is the correct way to use a
 * credential, while printing is the disclosure.
 *
 * Pure + exported for the unit test.
 */
export function credentialEmittingCommand(command: string): string | undefined {
  const printed = command.replace(CAPTURED_SPAN_RE, ' ')
  for (
    let i = 0, patterns = CREDENTIAL_EMITTING_PATTERNS, { length } = patterns;
    i < length;
    i += 1
  ) {
    const match = patterns[i]!.exec(printed)
    if (match) {
      return match[0]
    }
  }
  return undefined
}

/**
 * Whether `arg` names a file that holds credentials by convention.
 */
export function isCredentialPath(arg: string): boolean {
  // Strip a trailing shell redirect or quote noise before matching.
  const cleaned = arg.replace(/["']/g, '')
  return CREDENTIAL_PATH_PATTERNS.some(pattern => pattern.test(cleaned))
}

/**
 * The credential path a read-to-stdout command would print, if any.
 *
 * Pure + exported for the unit test.
 */
export function credentialReadTarget(
  binary: string,
  args: readonly string[],
): string | undefined {
  if (!READ_TO_STDOUT_BINARIES.includes(binary)) {
    return undefined
  }
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg.startsWith('-')) {
      continue
    }
    if (isCredentialPath(arg)) {
      return arg
    }
  }
  return undefined
}

export const hook = defineHook({
  check: bashGuard(command => {
    const emitted = credentialEmittingCommand(command)
    if (emitted) {
      return block(
        `no-credential-file-read-guard: \`${emitted}\` prints a credential to stdout.\n` +
          'A transcript is long-lived and replayed into context, so a secret printed once is disclosed.\n' +
          'fix: capture it instead (`KEY=$(…)`), or run the vowen reader: pnpm run credentials:token (metadata JSON) or `pnpm run credentials:token --exec <command>` to inject the token into a command.',
      )
    }
    for (
      let i = 0, binaries = READ_TO_STDOUT_BINARIES, { length } = binaries;
      i < length;
      i += 1
    ) {
      const binary = binaries[i]!
      const invocations = commandsFor(command, binary)
      for (let j = 0, count = invocations.length; j < count; j += 1) {
        const target = credentialReadTarget(binary, invocations[j]!.args)
        if (target) {
          return block(
            `no-credential-file-read-guard: \`${binary}\` would print ${target} to stdout.\n` +
              'A transcript is long-lived and replayed into context, so a secret printed once is disclosed.\n' +
              'fix: read it into a variable instead (`VALUE=$(... )`), or run the vowen reader: pnpm run credentials:token --exec <command>.',
          )
        }
      }
    }
    return undefined
  }),
  bypass: ['credential-file-read'],
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
