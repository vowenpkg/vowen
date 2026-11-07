#!/usr/bin/env node
// Claude Code PreToolUse hook — no-unmocked-net-guard.
//
// Blocks Write/Edit operations on a test file that performs HTTP against a
// third-party host without mocking it via `nock`. Live network in tests is
// flaky, slow, and a data-exfil surface; the keel pattern is
// `nock.disableNetConnect()` + endpoint stubs (see the `registry-*.test.mts`
// suites and `docs/vowen/agents.md/no-live-network-in-tests.md`).
//
// Detection model:
//   - Fires only on Write/Edit whose target path looks like a test file
//     (`*.test.*` or under a `test/` or `__tests__/` directory).
//   - Looks at the post-edit file content (`content` for Write, `new_string`
//     for Edit).
//   - Flags a network call: `httpJson(`, `httpText(`, `httpRequest(`,
//     `fetch(`, or `.request(` — the keel HTTP surface plus raw fetch.
//   - If the content references `nock`, the file mocks the network, allow.
//   - If every network call targets localhost / 127.0.0.1, a fixture server,
//     allow.
//   - Otherwise block.
//
// Bypass: `Allow unmocked-network-in-tests bypass` typed verbatim in a recent
// user turn.
//
// Fails open on parse errors or non-test files — under-blocking beats blocking
// on infrastructure problems.

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// A path is a test file if its basename matches `*.test.*` / `*.spec.*` or it
// lives under a `test/` or `__tests__/` directory.
export function isTestFilePath(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  if (/\.(?:spec|test)\.[cm]?[jt]sx?$/.test(normalized)) {
    return true
  }
  return /(?:^|\/)(?:test|tests|__tests__)\//.test(normalized)
}

// Network-call surfaces flagged in test bodies: the keel HTTP helpers and raw
// fetch / `.request(`.
const NETWORK_CALL_RE =
  /\b(?:fetch|httpJson|httpRequest|httpText)\s*\(|\.request\s*\(/

export function hasNetworkCall(text: string): boolean {
  return NETWORK_CALL_RE.test(text)
}

export function referencesNock(text: string): boolean {
  return /\bnock\b/.test(text)
}

// True when every literal URL/host in the text is localhost. If there are no
// literal hosts at all we can't prove it's localhost-only, so return false.
export function onlyLocalhostHosts(text: string): boolean {
  const urls = text.match(/https?:\/\/[^\s'"`)]+/g)
  if (!urls || urls.length === 0) {
    return false
  }
  return urls.every(u =>
    // Host is exactly 127.0.0.1 or localhost, immediately followed by a port
    // colon, a path slash, or end of string — no other hosts.
    /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/.test(u),
  )
}

// A bare `nock.enableNetConnect()`, with no host pattern. The argument form is
// what the shared setup uses to re-admit loopback; the bare form re-admits
// EVERYTHING, which is the one call that undoes the fail-closed gate.
const BLANKET_REENABLE_RE = /\bnock\.enableNetConnect\(\s*\)/

/**
 * True when a test re-opens the network wholesale.
 *
 * The shared vitest setup already calls `disableNetConnect()` and re-admits
 * loopback by pattern, so a test needs neither. A bare `enableNetConnect()` is
 * strictly a hole: in an `afterEach` it opens the network for every test after
 * the first, and in a non-isolated project it outlives the file that wrote it.
 *
 * Measured: 41 test files carried this, each re-declaring the policy the setup
 * owns. Nothing caught them because the guard only looked for network CALLS,
 * and re-enabling is not a call.
 */
export function reopensNetwork(text: string): boolean {
  return BLANKET_REENABLE_RE.test(text)
}

export function shouldBlock(filePath: string, content: string): boolean {
  if (!isTestFilePath(filePath)) {
    return false
  }
  if (reopensNetwork(content)) {
    return true
  }
  if (!hasNetworkCall(content)) {
    return false
  }
  if (referencesNock(content)) {
    return false
  }
  if (onlyLocalhostHosts(content)) {
    return false
  }
  return true
}

// editGuard handles the stdin drain, tool_name gate, file_path narrow, content
// extraction, and fail-open on any throw.
export const check = editGuard((filePath, content) => {
  if (!shouldBlock(filePath, content ?? '')) {
    return undefined
  }

  return block(
    [
      'no-unmocked-net-guard: test makes a live third-party HTTP call with no nock mock in the file - flaky, slow, and a data-exfil surface.',
      `where: ${filePath}`,
      "fix: mock the endpoint with nock, e.g. `nock('https://host').get('/path').reply(200, {...})` (see docs/vowen/agents.md/no-live-network-in-tests.md).",
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['unmocked-network-in-tests'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})
void runHook(hook, import.meta.url)
