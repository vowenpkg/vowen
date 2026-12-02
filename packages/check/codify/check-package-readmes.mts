#!/usr/bin/env node
/**
 * @file Enforce package README archetypes, 3rd-6th grade readability, and
 *   anti-pattern rules across `@vowen/*` workspace packages (and optional
 *   root).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  checkExportDocs,
  checkGateCliFlow,
  checkHeadingRules,
  checkHostWiring,
  checkLineProseAndLinks,
  checkReadabilityAndDupes,
  checkStructureRules,
  stripFencedBlocks,
} from './package-readme-rules.mts'
import type {
  PackageManifestInput,
  PackageReadmeArchetype,
  PackageReadmeRule,
  PackageReadmeViolation,
} from './package-readme-rules.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'

export type {
  PackageManifestInput,
  PackageReadmeArchetype,
  PackageReadmeRule,
  PackageReadmeViolation,
}

export interface PackageReadmesSummary {
  readonly ok: boolean
  readonly checkedFiles: number
  readonly violations: readonly PackageReadmeViolation[]
}

export function classifyPackageArchetype(
  pkg: PackageManifestInput,
): PackageReadmeArchetype {
  if (pkg.os?.length && pkg.cpu?.length && !pkg.bin) {
    return 'native-leaf'
  }
  if (pkg.name === '@vowen/cli') {
    return 'cli'
  }
  if (
    pkg.name.endsWith('-security-scanner') &&
    !pkg.name.includes('core-security-scanner')
  ) {
    return 'scanner'
  }
  if (pkg.name.endsWith('-security-plugin')) {
    return 'plugin'
  }
  if (
    pkg.exports &&
    typeof pkg.exports === 'object' &&
    !Array.isArray(pkg.exports) &&
    './presets' in (pkg.exports as Record<string, unknown>)
  ) {
    return 'preset'
  }
  return 'library'
}

export function checkPackageReadmeText(options: {
  readonly pkg: PackageManifestInput
  readonly relPath: string
  readonly markdown: string
  readonly mode?: 'source' | 'packed' | undefined
}): PackageReadmeViolation[] {
  const { markdown, pkg, relPath } = options
  const mode = options.mode ?? 'source'
  const archetype = classifyPackageArchetype(pkg)
  const stripped = stripFencedBlocks(markdown)
  const lines = stripped.split('\n')
  const rawLines = markdown.split('\n')

  return [
    ...checkHeadingRules(pkg.name, relPath, lines),
    ...checkStructureRules(archetype, relPath, stripped, markdown),
    ...lines.flatMap((line, i) =>
      checkLineProseAndLinks(relPath, i + 1, line, rawLines[i] ?? '', mode),
    ),
    ...checkReadabilityAndDupes(relPath, stripped, markdown),
    ...checkExportDocs(pkg, relPath, stripped, markdown),
    ...checkHostWiring(pkg.name, archetype, relPath, markdown),
    ...checkGateCliFlow(pkg.name, archetype, relPath, markdown),
  ]
}

function checkPackageDirectory(
  rootDir: string,
  pkgRel: string,
  readmeRel: string,
): PackageReadmeViolation[] | null {
  const pkgPath = path.join(rootDir, pkgRel)
  const readmePath = path.join(rootDir, readmeRel)
  if (!existsSync(pkgPath) || !existsSync(readmePath)) {
    return null
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageManifestInput
  return checkPackageReadmeText({
    pkg,
    relPath: readmeRel,
    markdown: readFileSync(readmePath, 'utf8'),
  })
}

export function checkPackageReadmes(options?: {
  readonly rootDir?: string | undefined
  readonly includeRoot?: boolean | undefined
}): PackageReadmesSummary {
  const rootDir = options?.rootDir ?? REPO_ROOT
  const targets: Array<[string, string]> = options?.includeRoot
    ? [['package.json', 'README.md']]
    : []
  const packagesDir = path.join(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    const dirs = readdirSync(packagesDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .toSorted()
    for (const dir of dirs) {
      targets.push([
        `packages/${dir}/package.json`,
        `packages/${dir}/README.md`,
      ])
    }
  }
  const violations: PackageReadmeViolation[] = []
  let checkedFiles = 0
  for (const [pkgRel, readmeRel] of targets) {
    const hits = checkPackageDirectory(rootDir, pkgRel, readmeRel)
    if (hits !== null) {
      checkedFiles += 1
      violations.push(...hits)
    }
  }
  return { ok: violations.length === 0, checkedFiles, violations }
}

export function runCheckPackageReadmesCli(
  args: readonly string[],
  options?: { readonly rootDir?: string | undefined },
): number {
  const summary = checkPackageReadmes({
    rootDir: options?.rootDir,
    includeRoot: args.includes('--include-root'),
  })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package READMEs check passed (${summary.checkedFiles} file(s)).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Validate package READMEs against archetypes, 3rd-6th grade readability, and anti-pattern laws',
  help: 'Usage: node check-package-readmes.mts [--include-root] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageReadmesCli, SCRIPT_META)
}
