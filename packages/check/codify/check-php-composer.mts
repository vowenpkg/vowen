#!/usr/bin/env node
/**
 * @file Enforce PHP Composer (`composer.json`) supply-chain hygiene: valid
 *   JSON, forbid `config.secure-http: false`, forbid `minimum-stability: "dev"`
 *   without `prefer-stable: true`, forbid plaintext `http://` repositories, and
 *   forbid unpinned `*` / `dev-main` / `dev-master` requirements.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ComposerViolation {
  file: string
  rule:
    | 'invalid-composer-json'
    | 'composer-insecure-http'
    | 'composer-unstable-minimum-stability'
    | 'composer-plaintext-repository'
    | 'composer-unpinned-dependency'
  message: string
}

export interface ComposerSummary {
  ok: boolean
  present: boolean
  violations: ComposerViolation[]
}

const UNPINNED_VER_RE = /^(?:\*|dev-(?:main|master))$/iu
const HTTP_RE = /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

function asObj(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function checkComposerJsonText(
  relFile: string,
  rawText: string,
): ComposerViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-composer-json',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  const doc = asObj(parsed)
  if (!doc) {
    return [
      {
        file: relFile,
        rule: 'invalid-composer-json',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const violations: ComposerViolation[] = []
  const config = asObj(doc['config'])
  if (config?.['secure-http'] === false) {
    violations.push({
      file: relFile,
      rule: 'composer-insecure-http',
      message: `${relFile} disables config.secure-http; require HTTPS package downloads.`,
    })
  }
  if (doc['minimum-stability'] === 'dev' && doc['prefer-stable'] !== true) {
    violations.push({
      file: relFile,
      rule: 'composer-unstable-minimum-stability',
      message: `${relFile} sets minimum-stability: "dev" without prefer-stable: true.`,
    })
  }

  const repos = Array.isArray(doc['repositories'])
    ? doc['repositories']
    : asObj(doc['repositories'])
      ? Object.values(doc['repositories'] as Record<string, unknown>)
      : []
  for (const repo of repos) {
    const rec = asObj(repo)
    if (typeof rec?.['url'] === 'string' && HTTP_RE.test(rec['url'])) {
      violations.push({
        file: relFile,
        rule: 'composer-plaintext-repository',
        message: `Composer repository URL "${rec['url']}" must use https://.`,
      })
    }
  }

  for (const section of ['require', 'require-dev']) {
    const deps = asObj(doc[section])
    if (!deps) {
      continue
    }
    for (const [pkg, ver] of Object.entries(deps)) {
      if (typeof ver === 'string' && UNPINNED_VER_RE.test(ver.trim())) {
        violations.push({
          file: relFile,
          rule: 'composer-unpinned-dependency',
          message: `Composer ${section} dependency "${pkg}" uses unpinned constraint "${ver}".`,
        })
      }
    }
  }
  return violations
}

export function checkPhpComposer(rootDir = REPO_ROOT): ComposerSummary {
  if (!hasRepoFile(rootDir, 'composer.json')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkComposerJsonText(
    'composer.json',
    readTextCached(rootDir, 'composer.json'),
  )
  return { ok: violations.length === 0, present: true, violations }
}

export function runCheckPhpComposerCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPhpComposer(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'PHP Composer check passed (composer.json verified).'
        : 'PHP Composer check passed (no composer.json present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce PHP composer.json supply-chain hygiene (secure-http, HTTPS repos, pinned dependencies, prefer-stable)',
  help: 'Usage: node check-php-composer.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPhpComposerCli, meta)
}
