#!/usr/bin/env node
/**
 * @file Enforce .NET / NuGet supply-chain and project hygiene across
 *   `nuget.config`, `Directory.Build.props`, `Directory.Packages.props`, and
 *   `*.csproj`: forbid plaintext `http://` NuGet sources,
 *   `allowInsecureConnections="true"`, `ClearTextPassword`, floating wildcard
 *   package versions, `<AllowUnsafeBlocks>true</AllowUnsafeBlocks>`, and
 *   `<NoWarn>` suppressing critical security analyzers (`CA2100`, `CA3001`,
 *   `CA5350`, `CA5351`).
 */

import path from 'node:path'

import { discoverTargetFiles } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readTextCached } from './shared.mts'

export interface DotnetProjectViolation {
  file: string
  line: number
  rule:
    | 'nuget-plaintext-source'
    | 'nuget-insecure-connections'
    | 'nuget-cleartext-password'
    | 'dotnet-wildcard-package-version'
    | 'dotnet-unsafe-blocks-enabled'
    | 'dotnet-security-analyzer-suppressed'
  message: string
}

export interface DotnetProjectSummary {
  ok: boolean
  checkedFiles: number
  violations: DotnetProjectViolation[]
}

const NUGET_RULES: ReadonlyArray<{
  rule:
    | 'nuget-plaintext-source'
    | 'nuget-insecure-connections'
    | 'nuget-cleartext-password'
  re: RegExp
  message: string
}> = [
  {
    rule: 'nuget-plaintext-source',
    re: /\bvalue\s*=\s*"http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\]))/iu,
    message: 'NuGet package sources must use https://.',
  },
  {
    rule: 'nuget-insecure-connections',
    re: /\ballowInsecureConnections\s*=\s*"true"/iu,
    message: 'Do not set allowInsecureConnections="true" in nuget.config.',
  },
  {
    rule: 'nuget-cleartext-password',
    re: /\bkey\s*=\s*"ClearTextPassword"/iu,
    message: 'Never commit ClearTextPassword credentials in nuget.config.',
  },
]

const PROJ_RULES: ReadonlyArray<{
  rule:
    | 'dotnet-wildcard-package-version'
    | 'dotnet-unsafe-blocks-enabled'
    | 'dotnet-security-analyzer-suppressed'
  re: RegExp
  message: string
}> = [
  {
    rule: 'dotnet-wildcard-package-version',
    re: /<(?:PackageReference|PackageVersion)\b[^>]*\bVersion\s*=\s*"[^"]*\*[^"]*"/iu,
    message: 'Pin .NET package versions without floating "*" wildcards.',
  },
  {
    rule: 'dotnet-unsafe-blocks-enabled',
    re: /<AllowUnsafeBlocks>\s*true\s*<\/AllowUnsafeBlocks>/iu,
    message:
      'Avoid enabling <AllowUnsafeBlocks>true</AllowUnsafeBlocks> globally.',
  },
  {
    rule: 'dotnet-security-analyzer-suppressed',
    re: /<NoWarn>[^<]*\b(?:CA2100|CA3001|CA5350|CA5351)\b[^<]*<\/NoWarn>/iu,
    message: 'Do not suppress .NET security analyzer rules via <NoWarn>.',
  },
]

export function checkDotnetFileText(
  relFile: string,
  text: string,
): DotnetProjectViolation[] {
  const isNuget = path.posix.basename(relFile).toLowerCase() === 'nuget.config'
  const rules = isNuget ? NUGET_RULES : PROJ_RULES
  const violations: DotnetProjectViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('<!--')) {
      continue
    }
    for (const spec of rules) {
      if (spec.re.test(trimmed)) {
        violations.push({
          file: relFile,
          line: index + 1,
          rule: spec.rule,
          message: spec.message,
        })
      }
    }
  }
  return violations
}

const DOTNET_TARGET = {
  kind: 'union' as const,
  targets: [
    {
      kind: 'root-match' as const,
      pattern: /^(?:nuget\.config|directory\.(?:build|packages)\.props)$/iu,
    },
    { kind: 'exts' as const, exts: ['.csproj'] },
  ],
}

export function checkDotnetProject(rootDir = REPO_ROOT): DotnetProjectSummary {
  const files = discoverTargetFiles(rootDir, DOTNET_TARGET)
  const violations: DotnetProjectViolation[] = []
  for (const rel of files) {
    violations.push(...checkDotnetFileText(rel, readTextCached(rootDir, rel)))
  }
  return { ok: violations.length === 0, checkedFiles: files.length, violations }
}

export function runCheckDotnetProjectCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDotnetProject(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `.NET project check passed (${summary.checkedFiles} file(s) verified).`,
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
    'Enforce .NET/NuGet hygiene (HTTPS sources, no ClearTextPassword, pinned versions, no unsafe blocks or suppressed security analyzers)',
  help: 'Usage: node check-dotnet-project.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckDotnetProjectCli, meta)
}
