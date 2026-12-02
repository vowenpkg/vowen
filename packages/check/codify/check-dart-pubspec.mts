#!/usr/bin/env node
/**
 * @file Enforce Dart / Flutter `pubspec.yaml` supply-chain hygiene: require
 *   `name:` and `environment:` SDK constraint, forbid plaintext `http://`
 *   dependency URLs, forbid unconstrained `any` dependency versions, and forbid
 *   mutable `ref: main` / `ref: master` git references.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface DartPubspecViolation {
  file: string
  line: number
  rule:
    | 'pubspec-missing-field'
    | 'pubspec-plaintext-http-url'
    | 'pubspec-unconstrained-any'
    | 'pubspec-mutable-git-ref'
  message: string
}

export interface DartPubspecSummary {
  ok: boolean
  present: boolean
  violations: DartPubspecViolation[]
}

const HTTP_URL_RE =
  /\burl\s*:\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const ANY_DEP_RE = /^\s{2}[a-z0-9_]+\s*:\s*any\s*$/u
const MUTABLE_REF_RE = /\bref\s*:\s*['"]?(?:main|master)['"]?\s*$/u

export function checkDartPubspecText(
  relFile: string,
  text: string,
): DartPubspecViolation[] {
  const violations: DartPubspecViolation[] = []
  if (!/^name\s*:\s*\S+/mu.test(text)) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'pubspec-missing-field',
      message: `${relFile} must declare a package "name:".`,
    })
  }
  if (!/^environment\s*:/mu.test(text)) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'pubspec-missing-field',
      message: `${relFile} must declare an "environment:" SDK constraint.`,
    })
  }

  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!.replace(/#.*$/u, '')
    const trimmed = raw.trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (HTTP_URL_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'pubspec-plaintext-http-url',
        message: 'Use https:// for hosted/git dependency URLs in pubspec.yaml.',
      })
    }
    if (ANY_DEP_RE.test(raw)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'pubspec-unconstrained-any',
        message:
          'Pin Dart dependency versions instead of using unconstrained "any".',
      })
    }
    if (MUTABLE_REF_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'pubspec-mutable-git-ref',
        message:
          'Pin git dependency ref to a tag or commit SHA instead of main/master.',
      })
    }
  }
  return violations
}

export function checkDartPubspec(rootDir = REPO_ROOT): DartPubspecSummary {
  if (!hasRepoFile(rootDir, 'pubspec.yaml')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkDartPubspecText(
    'pubspec.yaml',
    readTextCached(rootDir, 'pubspec.yaml'),
  )
  return { ok: violations.length === 0, present: true, violations }
}

export function runCheckDartPubspecCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDartPubspec(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Dart pubspec check passed (pubspec.yaml verified).'
        : 'Dart pubspec check passed (no pubspec.yaml present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce Dart/Flutter pubspec.yaml hygiene (name/environment, HTTPS URLs, no "any" or mutable main/master refs)',
  help: 'Usage: node check-dart-pubspec.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckDartPubspecCli, meta)
}
