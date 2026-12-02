#!/usr/bin/env node
/**
 * @file Enforce Maven/Gradle supply-chain hygiene when `pom.xml`,
 *   `build.gradle`, or `build.gradle.kts` exist: block plaintext `http://`
 *   repository URLs, `allowInsecureProtocol`, and hardcoded passwords.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface JavaGradleViolation {
  file: string
  line: number
  rule:
    | 'jvm-plaintext-repo'
    | 'jvm-insecure-protocol'
    | 'jvm-hardcoded-password'
  message: string
}

export interface JavaGradleSummary {
  ok: boolean
  checkedFiles: number
  violations: JavaGradleViolation[]
}

const PLAINTEXT_REPO_RE =
  /(?:<url>|url\s*[=(])\s*['"]?http:\/\/(?!(?:localhost|127\.0\.0\.1|maven\.apache\.org\/POM|www\.w3\.org))/iu
const INSECURE_PROTO_RE = /\b(?:is)?[Aa]llowInsecureProtocol\s*[=(]\s*true\b/u
const HARDCODED_PASSWORD_RE =
  /(?:<password>(?!\$\{)[^<]+<\/password>|\bpassword\s*=\s*['"](?!\$\{)[^'"]+['"])/iu

export function checkJavaGradleText(
  relPath: string,
  text: string,
): JavaGradleViolation[] {
  const violations: JavaGradleViolation[] = []
  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('<!--')) {
      continue
    }
    if (PLAINTEXT_REPO_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'jvm-plaintext-repo',
        message:
          'Plaintext http:// Maven/Gradle repository URL is forbidden; use https://.',
      })
    }
    if (INSECURE_PROTO_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'jvm-insecure-protocol',
        message: 'Gradle `allowInsecureProtocol = true` is forbidden.',
      })
    }
    if (HARDCODED_PASSWORD_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'jvm-hardcoded-password',
        message:
          'Hardcoded password in Maven/Gradle build file is forbidden; use env/properties.',
      })
    }
  }
  return violations
}

export function checkJavaGradle(
  rootDir = REPO_ROOT,
  candidates: readonly string[] = [
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
  ],
): JavaGradleSummary {
  const violations: JavaGradleViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkJavaGradleText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckJavaGradleCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkJavaGradle(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Java/Gradle check passed (${summary.checkedFiles} build file(s) verified).`,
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
    'Validate pom.xml and build.gradle* disallow plaintext repos, allowInsecureProtocol, and hardcoded passwords',
  help: 'Usage: node check-java-gradle.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckJavaGradleCli, meta)
}
