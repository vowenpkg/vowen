import { realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { defaultLaneCommandRunner } from './native-lanes.mts'
import { parseLcov } from './runner.mts'
import { validateLineCounts } from './line-totals.mts'
import type { LaneCommandRunner } from './lane-contract.mts'
import { verifyLlvmCoverageManifest } from './llvm-manifest.mts'
import type { LlvmCoverageManifest } from './llvm-manifest.mts'
import type { LlvmCoverageTools } from './llvm-toolchain.mts'

export interface LlvmCoverageRoot {
  root: string
  requiredSources: readonly string[]
}

function canonicalCoverageFile(file: string): string {
  const absolute = realpathSync(file)
  if (!statSync(absolute).isFile()) {
    throw new Error(
      `LLVM coverage input is not a file: ${file}. Supply existing instrumented objects and execution profiles.`,
    )
  }
  return absolute
}

function uniqueCoverageFiles(files: readonly string[], kind: string): string[] {
  const canonical = files.map(canonicalCoverageFile)
  if (!canonical.length || new Set(canonical).size !== canonical.length) {
    throw new Error(
      `LLVM coverage ${kind} inventory is empty or duplicated. Supply each input exactly once.`,
    )
  }
  return canonical
}

function insideCoverageRoot(root: string, file: string): boolean {
  const relative = normalizePath(path.relative(root, file))
  return (
    relative !== '..' &&
    !relative.startsWith('../') &&
    !path.isAbsolute(relative)
  )
}

export function partitionLlvmCoverage(
  lcov: string,
  repoRoot: string,
  roots: readonly LlvmCoverageRoot[],
): Map<string, string> {
  const canonicalRoots = roots.map(({ root }) =>
    realpathSync(path.resolve(repoRoot, root)),
  )
  if (
    !roots.length ||
    canonicalRoots.some((root, index) =>
      canonicalRoots.some(
        (other, otherIndex) =>
          index !== otherIndex && insideCoverageRoot(root, other),
      ),
    )
  ) {
    throw new Error(
      'LLVM coverage roots are empty, duplicated, or overlapping. Declare disjoint production source roots.',
    )
  }
  const sections = lcov.split('end_of_record').filter(section => section.trim())
  const records = sections.map(section => {
    const source = /^SF:(?<source>.+)$/m
      .exec(section)
      ?.groups?.['source']?.trim()
    if (!source) {
      throw new Error(
        'LLVM coverage record has no source path. Regenerate LCOV from the matched instrumented binaries.',
      )
    }
    return {
      __proto__: null,
      source: realpathSync(path.resolve(repoRoot, source)),
      section: `${section.trim()}\nend_of_record\n`,
    }
  })
  if (new Set(records.map(record => record.source)).size !== records.length) {
    throw new Error(
      'LLVM coverage repeats a source file. Export all instrumented objects in one llvm-cov invocation.',
    )
  }
  const reports = new Map<string, string>()
  for (const [index, config] of roots.entries()) {
    const root = canonicalRoots[index]!
    const selected = records.filter(record =>
      insideCoverageRoot(root, record.source),
    )
    for (const source of config.requiredSources) {
      const canonical = canonicalCoverageFile(path.resolve(repoRoot, source))
      if (
        !insideCoverageRoot(root, canonical) ||
        !selected.some(record => record.source === canonical)
      ) {
        throw new Error(
          `LLVM coverage is missing required source ${source} under ${config.root}. Instrument every production source and export every linked object.`,
        )
      }
    }
    const text = selected.map(record => record.section).join('')
    const files = parseLcov(text, repoRoot)
    let covered = 0
    let total = 0
    for (const file of files) {
      if (file.linesTotal !== 0 || file.linesHit !== 0) {
        validateLineCounts(file.linesHit, file.linesTotal)
      }
      covered += file.linesHit
      total += file.linesTotal
    }
    validateLineCounts(covered, total)
    reports.set(config.root, text)
  }
  return reports
}

export async function exportLlvmCoverage(config: {
  tools: LlvmCoverageTools
  manifest: LlvmCoverageManifest
  repoRoot: string
  profiles: readonly string[]
  objects: readonly string[]
  mergedProfile: string
  roots: readonly LlvmCoverageRoot[]
  runner?: LaneCommandRunner | undefined
}): Promise<Map<string, string>> {
  const {
    tools,
    repoRoot,
    mergedProfile,
    roots,
    runner = defaultLaneCommandRunner,
  } = config
  verifyLlvmCoverageManifest({
    manifest: config.manifest,
    toolchainVersion: tools.version,
    objects: config.objects,
    sources: roots.flatMap(root =>
      root.requiredSources.map(source => path.resolve(repoRoot, source)),
    ),
    profiles: config.profiles,
  })
  const profiles = uniqueCoverageFiles(config.profiles, 'profile')
  const objects = uniqueCoverageFiles(config.objects, 'object')
  if (profiles.some(profile => statSync(profile).size === 0)) {
    throw new Error(
      'LLVM coverage contains an empty execution profile. Run the instrumented tests before exporting coverage.',
    )
  }
  const merged = await runner(
    tools.llvmProfdata,
    ['merge', '-sparse', ...profiles, '-o', mergedProfile],
    { cwd: repoRoot, timeoutMs: 120_000 },
  )
  if (merged.exitCode !== 0 || merged.timedOut) {
    throw new Error(
      'LLVM profile merge failed. Verify profiles were produced by the pinned Clang toolchain and rerun instrumented tests.',
    )
  }
  const exported = await runner(
    tools.llvmCov,
    [
      'export',
      '-format=lcov',
      '-debuginfod=false',
      '-check-binary-ids',
      `-instr-profile=${mergedProfile}`,
      objects[0]!,
      ...objects.slice(1).flatMap(object => ['-object', object]),
    ],
    { cwd: repoRoot, timeoutMs: 120_000 },
  )
  if (exported.exitCode !== 0 || exported.timedOut) {
    throw new Error(
      'LLVM coverage export failed. Verify the instrumented binaries match the execution profiles and pinned toolchain.',
    )
  }
  return partitionLlvmCoverage(exported.stdout, repoRoot, roots)
}
