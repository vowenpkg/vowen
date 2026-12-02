#!/usr/bin/env node
/**
 * @file Enforce source & build hygiene under code-is-law:
 *
 *   - Block broken multi-line `c8 ignore next N` (N >= 2) directives in src/ and
 *     scripts/
 *   - Block `@deprecated` JSDoc markers (delete rather than deprecate)
 *   - Block permissive Claude flags (`--dangerously-skip-permissions` /
 *     `bypassPermissions`)
 *   - Block unannotated microarch pins (`target-cpu=native`, `+avx2`,
 *     `GOAMD64=v2|v3|v4`)
 */

import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  hasRepoFile,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface CodeHygieneViolation {
  file: string
  line: number
  rule:
    | 'broken-c8-ignore-next'
    | 'deprecated-marker'
    | 'permissive-agent-mode'
    | 'unannotated-microarch-pin'
    | 'hardcoded-git-path'
    | 'dynamic-eval-in-source'
    | 'ts-ignore-directive'
    | 'insecure-http-url'
    | 'tls-verification-disabled'
    | 'shell-injection-exec'
    | 'weak-random-for-security'
    | 'unsafe-innerhtml-assignment'
    | 'hardcoded-jwt-secret'
    | 'debugger-statement'
    | 'excessive-parent-traversal'
  message: string
}

export interface CodeHygieneSummary {
  ok: boolean
  scannedFiles: number
  violations: CodeHygieneViolation[]
}

const C8_MULTILINE_NEXT_RE = /\/\*\s*c8\s+ignore\s+next\s+(?:[2-9]|\d{2,})\b/u
const DEPRECATED_JSDOC_RE = /^\s*(?:\*|\/\*\*)\s*@deprecated\b/u
const PERMISSIVE_AGENT_RE =
  /--dangerously-skip-permissions\b|permissionMode\s*[:=]\s*['"]bypassPermissions['"]/u
const MICROARCH_PIN_RE =
  /\b(?:target-cpu=native|target-feature=\+avx2|GOAMD64=v[234])\b/u
const MICROARCH_ANNOTATION_RE =
  /#\s*microarch-pin:\s*(?:local-profiling\s*\|\s*removable:\s*\d{4}-\d{2}-\d{2}|controlled-target\s*-\s*\S+)/u
const HARDCODED_GIT_PATH_RE =
  /\/Applications\/Xcode\.app\/[^\s'"]*\/git\b|['"]\/usr\/bin\/git['"]/u
const DYNAMIC_EVAL_RE = /(?:^|[^.\w$])(?:eval\s*\(|new\s+Function\s*\()/u
const TS_IGNORE_RE = /@ts-(?:ignore|nocheck)\b/u
const INSECURE_HTTP_RE =
  /['"`]http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|example\.(?:com|org|net)|www\.w3\.org))[^'"`\s]+/u
const TLS_DISABLE_RE =
  /\brejectUnauthorized\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/u
const SHELL_INJECTION_EXEC_RE = /\bexec(?:Sync)?\s*\(\s*`[^\n]*\$\{/u
const WEAK_RANDOM_SECURITY_RE =
  /(?:token|secret|nonce|password|apiKey|sessionId)\b[^\n]*Math\.random\s*\(/iu
const UNSAFE_INNERHTML_RE = /\.innerHTML\s*=\s*`[^\n]*\$\{/u
const HARDCODED_JWT_SECRET_RE = /\bjwt\.sign\s*\([^,\n]+,\s*['"][^'"]{4,}['"]/u
const DEBUGGER_STMT_RE = /^\s*debugger\s*;?\s*$/u
const EXCESSIVE_PARENT_TRAVERSAL_RE = /from\s+['"](?:\.\.\/){5,}/u

const SOURCE_HYGIENE_PREFILTER_RE =
  /c8\s+ignore\s+next|@deprecated|--dangerously-skip-permissions|bypassPermissions|target-cpu=native|target-feature=\+avx2|GOAMD64=v|Xcode\.app|\/usr\/bin\/git|\beval\s*\(|new\s+Function\s*\(|@ts-(?:ignore|nocheck)|http:\/\/|rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|\bexec(?:Sync)?\s*\(\s*`|Math\.random|\.innerHTML\s*=|jwt\.sign|\bdebugger\b|(?:\.\.\/){5,}/gu

function countNewlines(text: string, from: number, to: number): number {
  let count = 0
  let pos = text.indexOf('\n', from)
  while (pos !== -1 && pos < to) {
    count += 1
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

export function checkSourceHygieneText(
  relPath: string,
  text: string,
  options: { checkPermissiveAgent?: boolean } = {},
): CodeHygieneViolation[] {
  SOURCE_HYGIENE_PREFILTER_RE.lastIndex = 0
  let match = SOURCE_HYGIENE_PREFILTER_RE.exec(text)
  if (match === null) {
    return []
  }
  const violations: CodeHygieneViolation[] = []
  let lineNo = 1
  let scannedPos = 0
  while (match !== null) {
    const matchIdx = match.index
    const prevNl = text.lastIndexOf('\n', matchIdx - 1)
    const lineStart = prevNl + 1
    lineNo += countNewlines(text, scannedPos, lineStart)
    const lineEnd = text.indexOf('\n', matchIdx)
    const line =
      lineEnd === -1 ? text.slice(lineStart) : text.slice(lineStart, lineEnd)
    const index = lineNo - 1
    if (C8_MULTILINE_NEXT_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'broken-c8-ignore-next',
        message:
          'Multi-line `c8 ignore next N` is broken; use `/* c8 ignore start - <reason> */` ... `/* c8 ignore stop */`.',
      })
    }
    if (DEPRECATED_JSDOC_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'deprecated-marker',
        message:
          '`@deprecated` marker found; delete unused symbols and update call sites in one change.',
      })
    }
    if (options.checkPermissiveAgent && PERMISSIVE_AGENT_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'permissive-agent-mode',
        message:
          'Permissive Claude mode (`--dangerously-skip-permissions` or `bypassPermissions`) is forbidden.',
      })
    }
    if (TS_IGNORE_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'ts-ignore-directive',
        message:
          '`@ts-ignore` / `@ts-nocheck` suppresses type checking; fix the types or use a documented `@ts-expect-error`.',
      })
    }
    const trimmed = line.trimStart()
    if (!trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      if (HARDCODED_GIT_PATH_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'hardcoded-git-path',
          message:
            'Hardcoded git binary path found; resolve `git` through PATH instead.',
        })
      }
      if (DYNAMIC_EVAL_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'dynamic-eval-in-source',
          message:
            'Dynamic code execution (`eval()` or `new Function()`) is forbidden in committed source.',
        })
      }
      if (INSECURE_HTTP_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'insecure-http-url',
          message:
            'Hardcoded plaintext `http://` URL found; use `https://` for non-local endpoints.',
        })
      }
      if (TLS_DISABLE_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'tls-verification-disabled',
          message:
            'Disabling TLS certificate verification (`rejectUnauthorized: false` / `NODE_TLS_REJECT_UNAUTHORIZED=0`) is forbidden.',
        })
      }
      if (SHELL_INJECTION_EXEC_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'shell-injection-exec',
          message:
            'Template interpolation inside `exec`/`execSync` risks shell injection; use `execFileSync`/`spawnSync` with an argument array.',
        })
      }
      if (WEAK_RANDOM_SECURITY_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'weak-random-for-security',
          message:
            'Math.random() is not cryptographically secure for tokens/secrets/nonces; use `node:crypto` `randomBytes`/`randomUUID`.',
        })
      }
      if (UNSAFE_INNERHTML_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'unsafe-innerhtml-assignment',
          message:
            'Template interpolation assigned to `.innerHTML` risks XSS; use `textContent` or a sanitizer.',
        })
      }
      if (HARDCODED_JWT_SECRET_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'hardcoded-jwt-secret',
          message:
            'Hardcoded string secret passed to `jwt.sign()`; load signing keys from environment/keychain.',
        })
      }
      if (DEBUGGER_STMT_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'debugger-statement',
          message: 'Remove stray `debugger` statement before committing.',
        })
      }
      if (EXCESSIVE_PARENT_TRAVERSAL_RE.test(line)) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'excessive-parent-traversal',
          message:
            'Excessive relative import traversal (5+ `../` levels); use package exports or shallower module layout.',
        })
      }
    }
    if (lineEnd === -1) {
      break
    }
    scannedPos = lineStart
    SOURCE_HYGIENE_PREFILTER_RE.lastIndex = lineEnd + 1
    match = SOURCE_HYGIENE_PREFILTER_RE.exec(text)
  }
  return violations
}

export function checkBuildConfigHygieneText(
  relPath: string,
  text: string,
  options: { checkPermissiveAgent?: boolean } = {},
): CodeHygieneViolation[] {
  if (
    !MICROARCH_PIN_RE.test(text) &&
    (!options.checkPermissiveAgent || !PERMISSIVE_AGENT_RE.test(text))
  ) {
    return []
  }
  const lines = text.split('\n')
  const violations: CodeHygieneViolation[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const prevLine = index > 0 ? lines[index - 1]! : ''
    if (
      MICROARCH_PIN_RE.test(line) &&
      !MICROARCH_ANNOTATION_RE.test(line) &&
      !MICROARCH_ANNOTATION_RE.test(prevLine)
    ) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'unannotated-microarch-pin',
        message:
          'Unannotated microarch pin found; use runtime CPU dispatch or annotate `# microarch-pin: controlled-target - <reason>` / `local-profiling | removable: YYYY-MM-DD`.',
      })
    }
    if (options.checkPermissiveAgent && PERMISSIVE_AGENT_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'permissive-agent-mode',
        message:
          'Permissive Claude mode (`--dangerously-skip-permissions` or `bypassPermissions`) is forbidden in workflows.',
      })
    }
  }
  return violations
}

function collectMatchingFiles(
  rootDir: string,
  relDirs: readonly string[],
  predicate: (relPath: string) => boolean,
  hasIndex: boolean,
): string[] {
  const found: string[] = []
  for (const relDir of relDirs) {
    collectFiles(rootDir, path.resolve(rootDir, relDir), predicate, found, true)
  }
  return [...new Set(hasIndex ? found : found.map(toPosix))].toSorted()
}

export function checkCodeHygiene(
  rootDir = REPO_ROOT,
  options: { sourceRoots?: readonly string[] } = {},
): CodeHygieneSummary {
  const sourceRoots = options.sourceRoots ?? ['src', 'scripts']
  const violations: CodeHygieneViolation[] = []
  let scannedFiles = 0
  const index = getActiveRepoFileIndex(rootDir)

  const sourceFiles = collectMatchingFiles(
    rootDir,
    sourceRoots,
    rel =>
      /\.(?:mts|mjs|ts|js)$/u.test(rel) &&
      !rel.endsWith('.test.mts') &&
      !rel.endsWith('.generated.mts') &&
      !rel.endsWith('.generated.js'),
    Boolean(index),
  )
  const cleanScope = openCleanBlobScope(rootDir, index, 'code-hygiene')
  const permScope = openCleanBlobScope(rootDir, index, 'code-hygiene:perm')
  const buildScope = openCleanBlobScope(rootDir, index, 'code-hygiene:build')
  for (const relFile of sourceFiles) {
    scannedFiles += 1
    const checkPermissiveAgent = relFile.startsWith('scripts/')
    const scope = checkPermissiveAgent ? permScope : cleanScope
    if (scope?.isClean(relFile)) {
      continue
    }
    const text = readTextCached(rootDir, relFile)
    const hits = checkSourceHygieneText(relFile, text, { checkPermissiveAgent })
    if (hits.length === 0) {
      scope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }

  const buildConfigs: string[] = []
  for (const candidate of ['Cargo.toml', '.cargo/config.toml']) {
    if (hasRepoFile(rootDir, candidate)) {
      buildConfigs.push(candidate)
    }
  }
  const workflowFiles = collectMatchingFiles(
    rootDir,
    ['.github/workflows'],
    rel => rel.endsWith('.yml') || rel.endsWith('.yaml'),
    Boolean(index),
  )

  for (const relFile of buildConfigs) {
    scannedFiles += 1
    if (buildScope?.isClean(relFile)) {
      continue
    }
    const hits = checkBuildConfigHygieneText(
      relFile,
      readTextCached(rootDir, relFile),
    )
    if (hits.length === 0) {
      buildScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  for (const relFile of workflowFiles) {
    scannedFiles += 1
    if (buildScope?.isClean(relFile)) {
      continue
    }
    const hits = checkBuildConfigHygieneText(
      relFile,
      readTextCached(rootDir, relFile),
      { checkPermissiveAgent: true },
    )
    if (hits.length === 0) {
      buildScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }

  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  }
}

export function runCheckCodeHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCodeHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Code hygiene check passed (${summary.scannedFiles} file(s) scanned).`,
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
    'Enforce source and build hygiene: no multi-line c8 ignore next N, no @deprecated, no permissive Claude flags, and no unannotated microarch pins',
  help: 'Usage: node check-code-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckCodeHygieneCli, meta)
}
