#!/usr/bin/env node
/**
 * @file Enforce Meson build & WrapDB supply-chain hygiene (`meson.build`,
 *   `subprojects/*.wrap`): forbid plaintext `http://` wrap URLs, require
 *   `source_hash` on `[wrap-file]` definitions, forbid mutable
 *   `revision = head`/`main`/`master` in `[wrap-git]`, and forbid `curl|wget`
 *   piped to a shell in `meson.build`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readRepoDirFiles, readTextCached } from './shared.mts'

export interface MesonBuildViolation {
  file: string
  line: number
  rule:
    | 'meson-plaintext-http-url'
    | 'meson-wrap-missing-hash'
    | 'meson-wrap-mutable-revision'
    | 'meson-curl-pipe-shell'
  message: string
}

export interface MesonBuildSummary {
  ok: boolean
  checkedFiles: number
  violations: MesonBuildViolation[]
}

const HTTP_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu
const MUTABLE_REV_RE = /^revision\s*=\s*(?:head|main|master)\s*$/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u

export function checkMesonFileText(
  relFile: string,
  text: string,
): MesonBuildViolation[] {
  const violations: MesonBuildViolation[] = []
  const isWrap = relFile.endsWith('.wrap')
  const isWrapFile = isWrap && /^\[wrap-file\]/mu.test(text)
  let hasSourceHash = false
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (HTTP_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'meson-plaintext-http-url',
        message: 'Use https:// for Meson wrap/download URLs.',
      })
    }
    if (isWrap && /^source_hash\s*=\s*[a-f0-9]{64}\b/iu.test(trimmed)) {
      hasSourceHash = true
    }
    if (isWrap && MUTABLE_REV_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'meson-wrap-mutable-revision',
        message:
          'Pin Meson [wrap-git] revision to an explicit tag or commit SHA instead of head/main/master.',
      })
    }
    if (!isWrap && CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'meson-curl-pipe-shell',
        message: 'Avoid piping curl/wget into a shell in meson.build.',
      })
    }
  }
  if (isWrapFile && !hasSourceHash) {
    violations.push({
      file: relFile,
      line: 1,
      rule: 'meson-wrap-missing-hash',
      message: `${relFile} [wrap-file] must pin a 64-char SHA-256 source_hash.`,
    })
  }
  return violations
}

function findMesonFiles(rootDir: string): string[] {
  const found: string[] = []
  if (hasRepoFile(rootDir, 'meson.build')) {
    found.push('meson.build')
  }
  const names = readRepoDirFiles(rootDir, 'subprojects')
  if (names) {
    for (const name of names) {
      if (name.endsWith('.wrap')) {
        found.push(`subprojects/${name}`)
      }
    }
  }
  return found.toSorted()
}

export function checkMesonBuild(rootDir = REPO_ROOT): MesonBuildSummary {
  const files = findMesonFiles(rootDir)
  const violations: MesonBuildViolation[] = []
  for (const rel of files) {
    violations.push(...checkMesonFileText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckMesonBuildCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkMesonBuild(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Meson build check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Meson/WrapDB supply-chain hygiene (HTTPS wrap URLs, SHA-256 source_hash, pinned revisions, safe meson.build)',
  help: 'Usage: node check-meson-build.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckMesonBuildCli, meta)
}
