#!/usr/bin/env node
/**
 * @file Enforce Pulumi project & stack config hygiene (`Pulumi.yaml` /
 *   `Pulumi.<stack>.yaml`): require `name:` and `runtime:` in `Pulumi.yaml`,
 *   forbid unencrypted plaintext secret keys in stack configs (must use
 *   `secure:` ciphertext), and reject non-localhost plaintext `http://` URLs.
 */

import path from 'node:path'

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface PulumiViolation {
  file: string
  line: number
  rule:
    | 'pulumi-missing-project-field'
    | 'pulumi-plaintext-secret'
    | 'pulumi-plaintext-http'
  message: string
}

export interface PulumiConfigSummary {
  ok: boolean
  checkedFiles: number
  violations: PulumiViolation[]
}

const PULUMI_FILE_RE = /^Pulumi(?:\.[A-Za-z0-9_-]+)?\.yaml$/u
const SECRET_KEY_RE =
  /^\s*[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]*(?:password|secret|token|apiKey|privateKey)\s*:\s*(\S.+)$/iu
const HTTP_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

export function checkPulumiText(
  relFile: string,
  text: string,
): PulumiViolation[] {
  const violations: PulumiViolation[] = []
  const isProject = path.posix.basename(relFile) === 'Pulumi.yaml'

  if (isProject) {
    if (!/^name\s*:\s*\S+/mu.test(text)) {
      violations.push({
        file: relFile,
        line: 1,
        rule: 'pulumi-missing-project-field',
        message: `${relFile} must declare a project "name:".`,
      })
    }
    if (!/^runtime\s*:/mu.test(text)) {
      violations.push({
        file: relFile,
        line: 1,
        rule: 'pulumi-missing-project-field',
        message: `${relFile} must declare a "runtime:".`,
      })
    }
  }

  const lines = text.split('\n')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.replace(/#.*$/u, '').trim()
    if (!trimmed) {
      continue
    }
    const lineNo = index + 1
    if (!isProject && SECRET_KEY_RE.test(lines[index]!)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'pulumi-plaintext-secret',
        message:
          'Encrypt sensitive Pulumi stack config values using "pulumi config set --secret" (secure: block).',
      })
    }
    if (HTTP_RE.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'pulumi-plaintext-http',
        message: 'Use https:// for remote URLs in Pulumi config.',
      })
    }
  }
  return violations
}

export function checkPulumiConfig(rootDir = REPO_ROOT): PulumiConfigSummary {
  const files = discoverTargetFiles(rootDir, {
    kind: 'root-match',
    pattern: PULUMI_FILE_RE,
  })
  const violations: PulumiViolation[] = []
  for (const rel of files) {
    violations.push(...checkPulumiText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckPulumiConfigCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPulumiConfig(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Pulumi config check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Pulumi project/stack config hygiene (name/runtime, encrypted secrets, HTTPS URLs)',
  help: 'Usage: node check-pulumi-config.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckPulumiConfigCli, meta)
}
