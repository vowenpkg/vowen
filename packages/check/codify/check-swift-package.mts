#!/usr/bin/env node
/**
 * @file Enforce Swift Package Manager supply-chain hygiene (`Package.swift` /
 *   `Package.resolved`): forbid plaintext `http://` dependency URLs, mutable
 *   branch pins (`branch:`), and `unsafeFlags`; validate `Package.resolved`
 *   JSON and require a commit `revision` on every pin.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface SwiftPackageViolation {
  file: string
  line?: number
  rule:
    | 'swift-plaintext-http-url'
    | 'swift-mutable-branch-pin'
    | 'swift-unsafe-flags'
    | 'invalid-package-resolved'
    | 'swift-pin-missing-revision'
  message: string
}

export interface SwiftPackageSummary {
  ok: boolean
  checkedFiles: number
  violations: SwiftPackageViolation[]
}

const HTTP_URL_RE =
  /\burl\s*:\s*"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const BRANCH_PIN_RE = /\bbranch\s*:\s*"[^"]+"|\.branch\s*\(/u
const UNSAFE_FLAGS_RE = /\.unsafeFlags\s*\(/u

export function checkPackageSwiftText(
  relFile: string,
  text: string,
): SwiftPackageViolation[] {
  const violations: SwiftPackageViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('//')) {
      continue
    }
    const lineNo = index + 1
    if (HTTP_URL_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'swift-plaintext-http-url',
        message: 'Swift package dependency URLs must use https:// or ssh.',
      })
    }
    if (BRANCH_PIN_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'swift-mutable-branch-pin',
        message:
          'Pin Swift dependencies to a semantic version or exact revision instead of a mutable branch.',
      })
    }
    if (UNSAFE_FLAGS_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'swift-unsafe-flags',
        message:
          'Avoid .unsafeFlags(...) in Package.swift; it breaks downstream package resolution.',
      })
    }
  }
  return violations
}

export function checkPackageResolvedText(
  relFile: string,
  rawText: string,
): SwiftPackageViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-package-resolved',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-package-resolved',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const doc = parsed as Record<string, unknown>
  const pins = Array.isArray(doc['pins'])
    ? doc['pins']
    : doc['object'] &&
        typeof doc['object'] === 'object' &&
        Array.isArray((doc['object'] as Record<string, unknown>)['pins'])
      ? ((doc['object'] as Record<string, unknown>)['pins'] as unknown[])
      : null
  if (!pins) {
    return [
      {
        file: relFile,
        rule: 'invalid-package-resolved',
        message: `${relFile} must contain a "pins" array.`,
      },
    ]
  }

  const violations: SwiftPackageViolation[] = []
  for (const entry of pins) {
    const pin =
      entry && typeof entry === 'object'
        ? (entry as Record<string, unknown>)
        : {}
    const state =
      pin['state'] && typeof pin['state'] === 'object'
        ? (pin['state'] as Record<string, unknown>)
        : {}
    const revision = state['revision']
    if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/iu.test(revision)) {
      const id =
        typeof pin['identity'] === 'string'
          ? pin['identity']
          : typeof pin['package'] === 'string'
            ? pin['package']
            : '<unknown>'
      violations.push({
        file: relFile,
        rule: 'swift-pin-missing-revision',
        message: `Swift pin "${id}" must lock a 40-char commit revision.`,
      })
    }
  }
  return violations
}

export function checkSwiftPackage(rootDir = REPO_ROOT): SwiftPackageSummary {
  const violations: SwiftPackageViolation[] = []
  let checkedFiles = 0
  if (hasRepoFile(rootDir, 'Package.swift')) {
    checkedFiles += 1
    violations.push(
      ...checkPackageSwiftText(
        'Package.swift',
        readTextCached(rootDir, 'Package.swift'),
      ),
    )
  }
  if (hasRepoFile(rootDir, 'Package.resolved')) {
    checkedFiles += 1
    violations.push(
      ...checkPackageResolvedText(
        'Package.resolved',
        readTextCached(rootDir, 'Package.resolved'),
      ),
    )
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckSwiftPackageCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkSwiftPackage(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Swift package check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      const loc = v.line ? `${v.file}:${v.line}` : v.file
      console.error(`FAIL [${v.rule}] ${loc}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Swift Package Manager hygiene (HTTPS URLs, no branch pins or unsafeFlags, Package.resolved revisions)',
  help: 'Usage: node check-swift-package.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckSwiftPackageCli, meta)
}
