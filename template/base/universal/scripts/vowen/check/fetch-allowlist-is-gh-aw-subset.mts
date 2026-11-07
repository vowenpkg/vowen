#!/usr/bin/env node
/**
 * @file `check --all` gate: the keel-owned local-agent egress allowlist
 *   (.config/vowen/fetch-allowlist.json) is a SUBSET of gh-aw's expanded
 *   firewall allowDomains — the hosts CI's agent firewall already trusts. This
 *   is one-directional containment (keel ⊆ gh-aw), NOT byte-equality: gh-aw
 *   owns its list (it expands the `defaults` bundle at compile time), so a
 *   gh-aw version bump that re-expands `defaults` must not flap this check. We
 *   only fail when the keel list grants a host gh-aw does NOT permit — a local
 *   egress reach the CI fence would block, i.e. a hole. Background:
 *   docs/vowen/agents.md/agent-egress.md.
 *   The keel side is the `"runtime"`-scoped subset of the ONE `hosts[]` list,
 *   read through _shared/fetch-allowlist.mts — the same reader the guard uses,
 *   so a grant cannot be visible to one consumer and not the other.
 *   Reference set = the union of every `allowDomains` array across the repo's
 *   compiled gh-aw `*.lock.yml` files. A gh-aw `*.suffix` wildcard covers any
 *   subdomain of `suffix`. Vacuous pass (exit 0) when the allowlist is absent
 *   a repo not yet onboarded, or no gh-aw lock declares allowDomains (a pure
 *   consumer with no agentic workflow — nothing to contain against here; the
 *   SSOT is validated in the repos that carry the workflow). Exit 1 only when a
 *   keel host escapes the gh-aw set.
 */

// Needs typed string stdout from `git ls-files`, no async.
// oxlint-disable-next-line keel/prefer-async-spawn -- sync check
import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { gitSync } from '../git/exec.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { getScriptLogger } from '../process/script-output.mts'

import {
  ALLOWLIST_REL,
  hostsForScope,
} from '../../../.claude/hooks/vowen/_shared/fetch-allowlist.mts'
import { REPO_ROOT } from '../paths.mts'

const logger = getScriptLogger()

// Every `allowDomains` array embedded in a gh-aw compiled lock, unioned. gh-aw
// writes the same list into multiple printf'd JSON blobs (main run + threat
// detection), sometimes with a one-host delta; the union is the most permissive
// gh-aw-trusted set, so containment never false-fails on a host one blob omits.
export function collectGhAwAllowDomains(lockText: string): string[] {
  const hosts: string[] = []
  const re = /"allowDomains"\s*:\s*\[([^\]]*)\]/gu
  let m: RegExpExecArray | null = re.exec(lockText)
  while (m) {
    const body = m[1]!
    // A JSON double-quoted string: opening `"`, then any mix of non-`"\`
    // characters or backslash-escaped pairs `\.`, then closing `"`.
    const strRe = /"((?:[^"\\]|\\.)*)"/gu
    let s: RegExpExecArray | null = strRe.exec(body)
    while (s) {
      hosts.push(s[1]!)
      s = strRe.exec(body)
    }
    m = re.exec(lockText)
  }
  return hosts
}

// A keel host is covered if it's an exact member of the gh-aw set, or a gh-aw
// `*.suffix` wildcard covers it. A keel `*.suffix` wildcard is covered only by
// an identical gh-aw wildcard, an exact-membership match — we never widen.
export function isCovered(host: string, ghSet: ReadonlySet<string>): boolean {
  if (ghSet.has(host)) {
    return true
  }
  if (host.startsWith('*.')) {
    return false
  }
  for (const entry of ghSet) {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(2)
      if (host === suffix || host.endsWith(`.${suffix}`)) {
        return true
      }
    }
  }
  return false
}

function listGhAwLocks(): string[] {
  try {
    const r = gitSync(['ls-files', '*.github/workflows/*.lock.yml'], {})
    if (r.status !== 0) {
      return []
    }
    const { stdout } = r
    return (typeof stdout === 'string' ? stdout : String(stdout))
      .split(/\r?\n/u)
      .map(s => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

export function main(): void {
  const allowlistPath = path.join(REPO_ROOT, ALLOWLIST_REL)

  if (!existsSync(allowlistPath)) {
    logger.log(
      `egress allowlist: no ${ALLOWLIST_REL} in this repo (not applicable).`,
    )
    process.exitCode = 0
  } else {
    let keelHosts: string[] = []
    let mode: unknown
    let parsedOk = false
    try {
      const parsed = JSON.parse(readFileSync(allowlistPath, 'utf8')) as {
        mode?: unknown | undefined
      }
      mode = parsed.mode
      // The runtime-scoped subset of the ONE `hosts[]` list, read through the
      // shared reader the guard uses. Reading a second array here is what let a
      // host be granted at runtime while escaping this containment check.
      const scoped = hostsForScope(parsed, 'runtime')
      if (!scoped) {
        logger.fail(
          `[fetch-allowlist] malformed ${ALLOWLIST_REL}: "hosts" must be an ` +
            `array of { host, scopes } entries. ` +
            `Fix: restore the array; edit template/base/universal/${ALLOWLIST_REL} + cascade.`,
        )
        process.exitCode = 1
      } else {
        keelHosts = scoped
        parsedOk = true
      }
    } catch (e) {
      logger.fail(
        `[fetch-allowlist] could not parse ${ALLOWLIST_REL}: ${String(e)}. ` +
          `Fix: it must be valid JSON; edit template/base/universal/${ALLOWLIST_REL} + cascade.`,
      )
      process.exitCode = 1
    }

    if (parsedOk) {
      const locks = listGhAwLocks()
      const ghHosts = new Set<string>()
      for (let i = 0, { length } = locks; i < length; i += 1) {
        try {
          for (const h of collectGhAwAllowDomains(
            readFileSync(locks[i]!, 'utf8'),
          )) {
            ghHosts.add(h)
          }
        } catch {
          // Unreadable lock — skip; a lock we can't read can't widen the set.
        }
      }

      if (ghHosts.size === 0) {
        logger.log(
          `egress allowlist: ${ALLOWLIST_REL} present, but no gh-aw lock declares ` +
            `allowDomains here — nothing to contain against (not applicable).`,
        )
        process.exitCode = 0
      } else {
        const escapes = keelHosts.filter(h => !isCovered(h, ghHosts))
        if (escapes.length === 0) {
          debugNs(
            'keel:check',
            `[fetch-allowlist] ${keelHosts.length} host(s) subset-of gh-aw ` +
              `firewall allowDomains (${ghHosts.size} trusted); mode="${String(mode)}".`,
          )
          process.exitCode = 0
        } else {
          logger.fail(
            `[fetch-allowlist] ${escapes.length} host(s) in ${ALLOWLIST_REL} are ` +
              `NOT permitted by gh-aw's firewall allowDomains:`,
          )
          for (let i = 0, { length } = escapes; i < length; i += 1) {
            logger.substep(escapes[i]!)
          }
          logger.error(
            `Wanted: every local-egress host also trusted by the CI agent fence. ` +
              `Fix: remove the host from template/base/universal/${ALLOWLIST_REL} + cascade, or ` +
              `add it to the network.allowed of whichever gh-aw workflow declares ` +
              `the fence, then recompile so the fence trusts it too.`,
          )
          process.exitCode = 1
        }
      }
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks local fetch hosts against workflow firewall policies',
  help: 'Usage: node scripts/vowen/check/fetch-allowlist-is-gh-aw-subset.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
