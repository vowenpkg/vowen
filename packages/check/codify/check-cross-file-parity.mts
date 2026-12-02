#!/usr/bin/env node
/**
 * @file Enforce cross-file and cross-repo semantic parity invariants that
 *   single-file linters cannot catch:
 *
 *   1. Soak-window parity across `.vowen/scripts/constants/soak.mts`
 *      (`SOAK_DAYS`), `.npmrc` (`min-release-age`), and `pnpm-workspace.yaml`.
 *   2. Node toolchain parity across `.node-version` and `.mise.toml`.
 *   3. Registry parity across `.npmrc` (`registry=`) and `.mise.toml`.
 *   4. Derived `allowDomains` parity inside `.config/fetch-allowlist.json`.
 *   5. `package.json` `packageManager` ↔ committed lockfile parity.
 *   6. Template/root `.mcp.json` ↔ on-disk launcher & MCP server scripts.
 *   7. `.config/external-tools.json` `gh-asset` tools ↔
 *      `.config/fetch-allowlist.json` GitHub host coverage.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { runSectionCli } from './rule-engine.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export interface CrossFileParityViolation {
  file: string
  rule:
    | 'parity-soak-window-drift'
    | 'parity-node-version-drift'
    | 'parity-npm-registry-drift'
    | 'parity-fetch-allowlist-drift'
    | 'parity-package-manager-lockfile'
    | 'parity-template-mcp-references'
    | 'parity-external-tools-allowlist'
  message: string
}

export interface CrossFileParitySummary {
  ok: boolean
  checkedFiles: number
  checkedInvariants: number
  violations: CrossFileParityViolation[]
}

function readIfExists(rootDir: string, rel: string): string | undefined {
  const index = getActiveRepoFileIndex(rootDir)
  if (index) {
    return index.fileSet.has(rel) ? readTextCached(rootDir, rel) : undefined
  }
  return existsSync(path.resolve(rootDir, rel))
    ? readTextCached(rootDir, rel)
    : undefined
}

function parseJsonRecord(
  raw: string | undefined,
): Record<string, unknown> | undefined {
  if (!raw) {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function checkSoakParity(
  rootDir: string,
  violations: CrossFileParityViolation[],
): number {
  const soakSrc = readIfExists(rootDir, '.vowen/scripts/constants/soak.mts')
  const npmrc = readIfExists(rootDir, '.npmrc')
  const workspace = readIfExists(rootDir, 'pnpm-workspace.yaml')

  const observations: Array<{ source: string; days: number }> = []
  const soakMatch = soakSrc
    ? /\bexport\s+const\s+SOAK_DAYS\s*=\s*(\d+)\b/u.exec(soakSrc)
    : null
  if (soakMatch) {
    observations.push({
      source: '.vowen/scripts/constants/soak.mts',
      days: Number(soakMatch[1]!),
    })
  }
  const npmrcMatch = npmrc
    ? /^\s*min-release-age\s*=\s*(\d+)\s*$/mu.exec(npmrc)
    : null
  if (npmrcMatch) {
    observations.push({ source: '.npmrc', days: Number(npmrcMatch[1]!) })
  }
  const wsMatch = workspace
    ? /^\s*minimumReleaseAge\s*:\s*(\d+)\s*$/mu.exec(workspace)
    : null
  if (wsMatch) {
    observations.push({
      source: 'pnpm-workspace.yaml',
      days: Number(wsMatch[1]!) / 1440,
    })
  }
  if (observations.length < 2) {
    return 0
  }
  const expected = observations[0]!
  for (const obs of observations.slice(1)) {
    if (obs.days !== expected.days) {
      violations.push({
        file: obs.source,
        rule: 'parity-soak-window-drift',
        message: `Soak window drift: ${obs.source} has ${obs.days} day(s) vs ${expected.source} (${expected.days} day(s)).`,
      })
    }
  }
  return observations.length
}

function checkNodeAndRegistryParity(
  rootDir: string,
  violations: CrossFileParityViolation[],
): number {
  let filesCounted = 0
  const nodeVersion = readIfExists(rootDir, '.node-version')?.trim()
  const miseToml = readIfExists(rootDir, '.mise.toml')
  const npmrc = readIfExists(rootDir, '.npmrc')

  if (nodeVersion && miseToml) {
    const miseNode = /^\s*node\s*=\s*['"]([^'"]+)['"]/mu.exec(miseToml)
    if (miseNode) {
      filesCounted += 2
      if (miseNode[1]! !== nodeVersion) {
        violations.push({
          file: '.mise.toml',
          rule: 'parity-node-version-drift',
          message: `Node version drift: .mise.toml pins "${miseNode[1]!}" while .node-version pins "${nodeVersion}".`,
        })
      }
    }
  }

  if (npmrc && miseToml) {
    const npmrcReg = /^\s*registry\s*=\s*(\S+)\s*$/mu.exec(npmrc)
    const miseReg = /^\s*NPM_CONFIG_REGISTRY\s*=\s*['"]([^'"]+)['"]/mu.exec(
      miseToml,
    )
    if (npmrcReg && miseReg) {
      filesCounted += 1
      if (npmrcReg[1]! !== miseReg[1]!) {
        violations.push({
          file: '.mise.toml',
          rule: 'parity-npm-registry-drift',
          message: `Registry drift: .mise.toml NPM_CONFIG_REGISTRY="${miseReg[1]!}" differs from .npmrc registry="${npmrcReg[1]!}".`,
        })
      }
    }
  }
  return filesCounted
}

function checkFetchAllowlistAndExternalToolsParity(
  rootDir: string,
  violations: CrossFileParityViolation[],
): number {
  const rel = '.config/fetch-allowlist.json'
  const doc = parseJsonRecord(readIfExists(rootDir, rel))
  if (
    !doc ||
    !Array.isArray(doc['hosts']) ||
    !Array.isArray(doc['allowDomains'])
  ) {
    return 0
  }
  const allHosts = new Set<string>()
  const runtimeHosts: string[] = []
  for (const entry of doc['hosts']) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>)['host'] === 'string'
    ) {
      const host = (entry as Record<string, unknown>)['host'] as string
      allHosts.add(host)
      const scopes = (entry as Record<string, unknown>)['scopes']
      if (Array.isArray(scopes) && scopes.includes('runtime')) {
        runtimeHosts.push(host)
      }
    }
  }

  const expectedRuntime = [...new Set(runtimeHosts)].toSorted()
  const actualDomains = [
    ...new Set(
      doc['allowDomains'].filter((d): d is string => typeof d === 'string'),
    ),
  ].toSorted()
  if (JSON.stringify(expectedRuntime) !== JSON.stringify(actualDomains)) {
    violations.push({
      file: rel,
      rule: 'parity-fetch-allowlist-drift',
      message: `${rel} "allowDomains" is out of sync with runtime-scoped "hosts".`,
    })
  }

  let filesCounted = 1
  const toolsDoc = parseJsonRecord(
    readIfExists(rootDir, '.config/external-tools.json'),
  )
  const tools = toolsDoc?.['tools']
  if (tools && typeof tools === 'object' && !Array.isArray(tools)) {
    filesCounted += 1
    const hasGhAsset = Object.values(tools as Record<string, unknown>).some(
      t =>
        Boolean(t) &&
        typeof t === 'object' &&
        (t as Record<string, unknown>)['origin'] === 'gh-asset',
    )
    if (
      hasGhAsset &&
      (!allHosts.has('api.github.com') || !allHosts.has('github.com'))
    ) {
      violations.push({
        file: '.config/external-tools.json',
        rule: 'parity-external-tools-allowlist',
        message:
          '.config/external-tools.json uses gh-asset downloads, but .config/fetch-allowlist.json is missing api.github.com or github.com.',
      })
    }
  }
  return filesCounted
}

function checkPackageManagerLockfileParity(
  rootDir: string,
  violations: CrossFileParityViolation[],
): number {
  const pkg = parseJsonRecord(readIfExists(rootDir, 'package.json'))
  const pm =
    typeof pkg?.['packageManager'] === 'string' ? pkg['packageManager'] : ''
  if (!pm) {
    return 0
  }
  const manager = pm.split('@')[0]!
  const expectedLockfiles: Record<string, readonly string[]> = {
    pnpm: ['pnpm-lock.yaml'],
    npm: ['package-lock.json'],
    yarn: ['yarn.lock'],
    bun: ['bun.lock', 'bun.lockb'],
  }
  const expected = expectedLockfiles[manager]
  if (!expected) {
    return 0
  }
  const present = expected.some(lf => existsSync(path.resolve(rootDir, lf)))
  if (!present) {
    violations.push({
      file: 'package.json',
      rule: 'parity-package-manager-lockfile',
      message: `package.json declares packageManager "${pm}" without a matching lockfile (${expected.join(' or ')}).`,
    })
  }
  return 1
}

function checkTemplateMcpReferences(
  rootDir: string,
  violations: CrossFileParityViolation[],
): number {
  let counted = 0
  for (const rel of ['template/base/universal/.mcp.json', '.mcp.json']) {
    const doc = parseJsonRecord(readIfExists(rootDir, rel))
    const servers = doc?.['mcpServers']
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
      continue
    }
    counted += 1
    for (const [name, cfg] of Object.entries(
      servers as Record<string, unknown>,
    )) {
      if (!cfg || typeof cfg !== 'object') {
        continue
      }
      const args = (cfg as Record<string, unknown>)['args']
      if (!Array.isArray(args)) {
        continue
      }
      for (const arg of args) {
        if (
          typeof arg === 'string' &&
          (arg.startsWith('.config/') || arg.startsWith('.vowen/')) &&
          !existsSync(path.resolve(rootDir, arg))
        ) {
          violations.push({
            file: rel,
            rule: 'parity-template-mcp-references',
            message: `${rel} server "${name}" references missing repo file "${arg}".`,
          })
        }
      }
    }
  }
  return counted
}

export function checkCrossFileParity(
  rootDir = REPO_ROOT,
): CrossFileParitySummary {
  const violations: CrossFileParityViolation[] = []
  const checkedFiles =
    checkSoakParity(rootDir, violations) +
    checkNodeAndRegistryParity(rootDir, violations) +
    checkFetchAllowlistAndExternalToolsParity(rootDir, violations) +
    checkPackageManagerLockfileParity(rootDir, violations) +
    checkTemplateMcpReferences(rootDir, violations)
  return {
    ok: violations.length === 0,
    checkedFiles,
    checkedInvariants: 7,
    violations,
  }
}

export function runCheckCrossFileParityCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkCrossFileParity(rootDir)
  return runSectionCli('Cross-file parity', summary, args)
}

const meta: ScriptMeta = {
  describe:
    'Enforce 7 cross-file/cross-repo parity invariants (soak window, Node version, registry, allowlist, lockfile, MCP template refs, external-tools)',
  help: 'Usage: node check-cross-file-parity.mts [--json]',
  json: 'native',
  intents: ['check cross file parity', 'check parity invariants'],
}

if (isMainModule(import.meta.url)) {
  runMain(runCheckCrossFileParityCli, meta)
}
