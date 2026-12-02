/**
 * @file CLI runner for `vowen-bom` (`@vowen/bom`).
 */

import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { findBomAnomalies } from './formats.mts'
import { generateSbom, getSbomCapabilities } from './generate.mts'
import type { CycloneDxSpecVersion, SbomFormat, SbomScope } from './types.mts'

function readOptionValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const idx = args.indexOf(flag)
  if (idx !== -1 && args[idx + 1]) {
    return args[idx + 1]
  }
  const prefix = `${flag}=`
  const inline = args.find(arg => arg.startsWith(prefix))
  return inline ? inline.slice(prefix.length) : undefined
}

const HELP_TEXT = [
  'Usage: vowen-bom [dir] [options]',
  '',
  'Options:',
  '  --format <cyclonedx|spdx>       Output format (default: cyclonedx)',
  '  --spec-version <1.5|1.6>        CycloneDX spec version (default: 1.6)',
  '  --scope <auto|project|workspace> Workspace discovery scope (default: auto)',
  '  --output <path>                 Write SBOM JSON to file instead of stdout',
  '  --no-dev                        Exclude development dependencies',
  '  --deterministic                 Use fixed timestamp and deterministic UUID',
  '  --enrich                        Enrich components via api.deps.dev (keyless)',
  '  --no-cache                      Bypass on-disk deps.dev enrichment cache',
  '  --cache-ttl-days <N>            Override deps.dev cache TTL in days (default: 7)',
  '  --check-anomalies               Exit 1 if duplicate or unpinned versions exist',
  '  --describe                      Print machine-readable capabilities JSON',
  '  --help                          Show this help text',
].join('\n')

export async function runBomCli(args: readonly string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP_TEXT)
    return 0
  }
  if (args.includes('--describe')) {
    console.log(JSON.stringify(getSbomCapabilities(), null, 2))
    return 0
  }

  const targetDir =
    args.find(
      (arg, idx) =>
        !arg.startsWith('-') &&
        (idx === 0 ||
          ![
            '--format',
            '--spec-version',
            '--scope',
            '--output',
            '--cache-ttl-days',
          ].includes(args[idx - 1] ?? '')),
    ) ?? '.'

  const format = (readOptionValue(args, '--format') ??
    'cyclonedx') as SbomFormat
  const specVersion = (readOptionValue(args, '--spec-version') ??
    '1.6') as CycloneDxSpecVersion
  const scope = (readOptionValue(args, '--scope') ?? 'auto') as SbomScope
  const outputPath = readOptionValue(args, '--output')
  const includeDev = !args.includes('--no-dev')
  const deterministic = args.includes('--deterministic')
  const enrich = args.includes('--enrich')
  const noCache = args.includes('--no-cache')
  const ttlDaysRaw = readOptionValue(args, '--cache-ttl-days')
  let cacheTtlMs: number | undefined
  if (ttlDaysRaw !== undefined) {
    const parsed = Number(ttlDaysRaw)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      console.error(
        `vowen-bom error: --cache-ttl-days must be a positive number (got "${ttlDaysRaw}").`,
      )
      return 1
    }
    cacheTtlMs = parsed * 86_400_000
  }
  const checkAnomalies = args.includes('--check-anomalies')

  try {
    const result = await generateSbom(targetDir, {
      format,
      specVersion,
      scope,
      includeDev,
      deterministic,
      enrich,
      ...(enrich && (noCache || cacheTtlMs !== undefined)
        ? {
            enrichOptions: {
              ...(noCache ? { cacheDir: false as const } : {}),
              ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
            },
          }
        : {}),
    })
    const serialized = `${JSON.stringify(result.document, null, 2)}\n`
    if (outputPath) {
      writeFileSync(path.resolve(outputPath), serialized, 'utf8')
      console.error(
        `Wrote ${result.format} SBOM (${result.summary.components} components, ${result.summary.edges} edges) to ${outputPath}.`,
      )
    } else {
      process.stdout.write(serialized)
    }
    if (checkAnomalies && result.format === 'cyclonedx') {
      const anomalies = findBomAnomalies(result.document.components)
      if (anomalies.length > 0) {
        for (const anomaly of anomalies) {
          console.error(`ANOMALY [${anomaly.kind}] ${anomaly.message}`)
        }
        return 1
      }
    }
    return 0
  } catch (error) {
    console.error(
      `vowen-bom error: ${error instanceof Error ? error.message : String(error)}`,
    )
    return 1
  }
}
