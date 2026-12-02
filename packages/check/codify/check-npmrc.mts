#!/usr/bin/env node
/**
 * @file Enforce `.npmrc` supply-chain hardening under code-is-law:
 *
 *   - Block hardcoded `_authToken` / `_password` credentials.
 *   - Block `strict-ssl=false` and plaintext `http://` registries.
 *   - Require `min-release-age` (when declared) to be at least 7 days.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export const MIN_NPMRC_RELEASE_AGE_DAYS = 7

export interface NpmrcViolation {
  line: number
  rule:
    | 'npmrc-hardcoded-credential'
    | 'npmrc-strict-ssl-disabled'
    | 'npmrc-plaintext-registry'
    | 'npmrc-release-age-below-7d'
  message: string
}

export interface NpmrcCheckSummary {
  ok: boolean
  present: boolean
  violations: NpmrcViolation[]
}

const HARDCODED_AUTH_RE =
  /(?:_authToken|_auth|_password)\s*=\s*(?!\$\{[A-Za-z0-9_]+\})\S+/u
const STRICT_SSL_FALSE_RE = /^strict-ssl\s*=\s*false\b/iu
const PLAINTEXT_REGISTRY_RE =
  /^(?:@[a-z0-9._-]+:)?registry\s*=\s*http:\/\/(?!(?:localhost|127\.0\.0\.1))/iu
const MIN_RELEASE_AGE_RE = /^min-release-age\s*=\s*(\d+)/u

export function checkNpmrcText(
  text: string,
  minDays = MIN_NPMRC_RELEASE_AGE_DAYS,
): NpmrcViolation[] {
  const violations: NpmrcViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue
    }
    if (HARDCODED_AUTH_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'npmrc-hardcoded-credential',
        message:
          'Hardcoded credential in .npmrc; reference an env var like `${NPM_TOKEN}` or use browser auth.',
      })
    }
    if (STRICT_SSL_FALSE_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'npmrc-strict-ssl-disabled',
        message: 'Disabling strict-ssl in .npmrc is forbidden.',
      })
    }
    if (PLAINTEXT_REGISTRY_RE.test(trimmed)) {
      violations.push({
        line: index + 1,
        rule: 'npmrc-plaintext-registry',
        message:
          'Plaintext http:// registry in .npmrc is forbidden; use https://.',
      })
    }
    const ageMatch = MIN_RELEASE_AGE_RE.exec(trimmed)
    if (ageMatch?.[1]) {
      const days = Number.parseInt(ageMatch[1], 10)
      if (days < minDays) {
        violations.push({
          line: index + 1,
          rule: 'npmrc-release-age-below-7d',
          message: `min-release-age=${days} in .npmrc is below the ${minDays}-day soak floor.`,
        })
      }
    }
  }
  return violations
}

export function checkNpmrc(rootDir = REPO_ROOT): NpmrcCheckSummary {
  if (!hasRepoFile(rootDir, '.npmrc')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkNpmrcText(readTextCached(rootDir, '.npmrc'))
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckNpmrcCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNpmrc(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? '.npmrc check passed.'
        : '.npmrc check passed (no .npmrc present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] .npmrc:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce .npmrc supply-chain hardening (no hardcoded tokens, strict-ssl, HTTPS registry, >= 7d soak)',
  help: 'Usage: node check-npmrc.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckNpmrcCli, meta)
}
