#!/usr/bin/env node
/**
 * @file Enforce C/C++ package manager (`conanfile.txt`, `conanfile.py`,
 *   `vcpkg.json`, `vcpkg-configuration.json`) supply-chain hygiene: valid JSON
 *   for vcpkg files, require `baseline` on `vcpkg-configuration.json`
 *   registries, forbid plaintext `http://` URLs, forbid `verify_ssl=False`,
 *   and forbid unbounded `[*]` version ranges in `conanfile.txt`.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface ConanVcpkgViolation {
  file: string
  line?: number
  rule:
    | 'invalid-vcpkg-json'
    | 'vcpkg-missing-registry-baseline'
    | 'cpp-pkg-plaintext-http'
    | 'conan-tls-disabled'
    | 'conan-wildcard-version'
  message: string
}

export interface ConanVcpkgSummary {
  ok: boolean
  checkedFiles: number
  violations: ConanVcpkgViolation[]
}

const CANDIDATES = [
  'conanfile.txt',
  'conanfile.py',
  'vcpkg.json',
  'vcpkg-configuration.json',
]
const HTTP_RE = /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu

function checkVcpkgJson(
  relFile: string,
  rawText: string,
): ConanVcpkgViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        file: relFile,
        rule: 'invalid-vcpkg-json',
        message: `Invalid JSON in ${relFile}: ${String(error)}`,
      },
    ]
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [
      {
        file: relFile,
        rule: 'invalid-vcpkg-json',
        message: `${relFile} must be a JSON object.`,
      },
    ]
  }
  const doc = parsed as Record<string, unknown>
  const violations: ConanVcpkgViolation[] = []
  if (HTTP_RE.test(rawText)) {
    violations.push({
      file: relFile,
      rule: 'cpp-pkg-plaintext-http',
      message: `${relFile} contains a plaintext http:// URL; use https://.`,
    })
  }
  if (relFile.endsWith('vcpkg-configuration.json')) {
    const defReg = doc['default-registry']
    if (defReg && typeof defReg === 'object') {
      const baseline = (defReg as Record<string, unknown>)['baseline']
      if (typeof baseline !== 'string' || !baseline.trim()) {
        violations.push({
          file: relFile,
          rule: 'vcpkg-missing-registry-baseline',
          message: `${relFile} default-registry must specify a pinned "baseline".`,
        })
      }
    }
    if (Array.isArray(doc['registries'])) {
      for (const reg of doc['registries']) {
        if (reg && typeof reg === 'object') {
          const baseline = (reg as Record<string, unknown>)['baseline']
          if (typeof baseline !== 'string' || !baseline.trim()) {
            violations.push({
              file: relFile,
              rule: 'vcpkg-missing-registry-baseline',
              message: `${relFile} registry entry must specify a pinned "baseline".`,
            })
          }
        }
      }
    }
  }
  return violations
}

export function checkConanVcpkgText(
  relFile: string,
  text: string,
): ConanVcpkgViolation[] {
  if (relFile.endsWith('.json')) {
    return checkVcpkgJson(relFile, text)
  }
  const violations: ConanVcpkgViolation[] = []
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
        rule: 'cpp-pkg-plaintext-http',
        message: `Use https:// instead of plaintext http:// in ${relFile}.`,
      })
    }
    if (/\bverify_ssl\s*=\s*False\b/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'conan-tls-disabled',
        message: 'Do not disable verify_ssl in Conan recipes.',
      })
    }
    if (/\/\[\s*\*\s*\]/u.test(trimmed)) {
      violations.push({
        file: relFile,
        line: lineNo,
        rule: 'conan-wildcard-version',
        message:
          'Pin Conan dependency versions instead of unbounded [*] ranges.',
      })
    }
  }
  return violations
}

export function checkConanVcpkg(rootDir = REPO_ROOT): ConanVcpkgSummary {
  const violations: ConanVcpkgViolation[] = []
  let checkedFiles = 0
  for (const rel of CANDIDATES) {
    if (!hasRepoFile(rootDir, rel)) {
      continue
    }
    checkedFiles += 1
    violations.push(...checkConanVcpkgText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckConanVcpkgCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkConanVcpkg(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Conan/vcpkg check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce Conan/vcpkg supply-chain hygiene (HTTPS URLs, pinned baselines/versions, TLS verification)',
  help: 'Usage: node check-conan-vcpkg.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckConanVcpkgCli, meta)
}
