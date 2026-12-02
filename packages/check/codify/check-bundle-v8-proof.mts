#!/usr/bin/env node
/**
 * @file Automated V8 bundle proof gate: verifies built bundles (`dist/**`,
 *   `packages/check/codify/dist/**`, `setup-vpg.mjs`) have zero
 *   `__name()` keepNames helpers, zero 2-byte non-Latin-1 script strings, and
 *   (via Node `--trace-deopt` / `--trace-ic` / `--log-maps` wired into
 *   `packages/check/repo/deopt.mts`) zero
 *   `Normalize_AttributesMismatchProtoMap` transitions and zero megamorphic IC
 *   regressions.
 */

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  filterProjectFindings,
  isLineInVendoredBundleSection,
  parseV8MapLog,
  parseV8TraceDeopt,
  parseV8TraceIc,
} from '../repo/deopt.mts'
import type { DeoptFinding, DeoptSeverity } from '../repo/deopt.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { toPosix } from './shared.mts'
import { lexSource, offsetToLine } from './source-lexer.mts'

export type BundleV8ProofRule =
  | 'bundle-keep-names-helper'
  | 'bundle-non-latin1-script'
  | 'v8-normalize-proto-map'
  | 'v8-bundle-deopt'
  | 'v8-megamorphic-ic'
  | 'v8-probe-failed'

export interface BundleV8Violation {
  file: string
  line: number
  rule: BundleV8ProofRule
  message: string
}

export interface BundleRuntimeProbeResult {
  status: number
  stdout: string
  stderr: string
  mapLog: string
}

export interface BundleProbeTarget {
  readonly file: string
  readonly args: readonly string[]
}

export interface BundleV8ProofSummary {
  ok: boolean
  checkedBundles: number
  probedTargets: number
  latin1Bundles: number
  asciiBundles: number
  keepNamesClean: boolean
  normalizeProtoMapCount: number
  megamorphicIcCount: number
  vendoredMegamorphicIcCount: number
  bundleDeoptCount: number
  vendoredBundleDeoptCount: number
  violations: BundleV8Violation[]
}

const BUNDLE_EXT_RE = /\.(?:cjs|mjs|mts|js)$/u
const KEEP_NAMES_RE =
  /(?:\b(?:var|const|let|function)\s+__name\b|\b__name\s*\()/u

const DEFAULT_BUNDLE_DIRS = [
  'dist/bin',
  'dist/chunks',
  'packages/check/codify/dist',
] as const

const DEFAULT_EXTRA_BUNDLES = [
  'template/base/universal/.github/actions/vowen/setup/setup-vpg.mjs',
] as const

const DEFAULT_RUNTIME_PROBES: readonly BundleProbeTarget[] = [
  {
    file: 'packages/check/codify/dist/codify-hook.generated.mjs',
    args: ['--describe'],
  },
  {
    file: 'packages/check/codify/dist/codify-scoped.generated.mjs',
    args: ['--list-checks'],
  },
  {
    file: 'packages/check/codify/dist/codify.generated.mjs',
    args: ['--describe'],
  },
  {
    file: 'dist/bin/vowen.cjs',
    args: ['--help'],
  },
] as const

export function discoverBuiltBundles(rootDir = REPO_ROOT): string[] {
  const found: string[] = []
  for (let i = 0, { length } = DEFAULT_BUNDLE_DIRS; i < length; i += 1) {
    const relDir = DEFAULT_BUNDLE_DIRS[i]!
    const absDir = path.resolve(rootDir, relDir)
    if (!existsSync(absDir)) {
      continue
    }
    const entries = readdirSync(absDir, { withFileTypes: true })
    for (let j = 0, eLen = entries.length; j < eLen; j += 1) {
      const entry = entries[j]!
      if (entry.isFile() && BUNDLE_EXT_RE.test(entry.name)) {
        found.push(toPosix(path.posix.join(relDir, entry.name)))
      }
    }
  }
  for (let i = 0, { length } = DEFAULT_EXTRA_BUNDLES; i < length; i += 1) {
    const rel = DEFAULT_EXTRA_BUNDLES[i]!
    if (existsSync(path.resolve(rootDir, rel))) {
      found.push(rel)
    }
  }
  return [...new Set(found)].toSorted()
}

export function checkBundleStaticV8Proof(
  relPath: string,
  text: string,
): {
  isLatin1: boolean
  isAscii: boolean
  violations: BundleV8Violation[]
} {
  const violations: BundleV8Violation[] = []
  let firstNonLatin1Offset = -1
  let firstNonLatin1Code = 0
  let isAscii = true

  for (let i = 0, { length } = text; i < length; i += 1) {
    const code = text.charCodeAt(i)
    if (code > 0x7f) {
      isAscii = false
      if (code > 0xff && firstNonLatin1Offset === -1) {
        firstNonLatin1Offset = i
        firstNonLatin1Code = code
      }
    }
  }

  const isLatin1 = firstNonLatin1Offset === -1
  if (!isLatin1) {
    let line = 1
    for (let i = 0; i < firstNonLatin1Offset; i += 1) {
      if (text.charCodeAt(i) === 10) {
        line += 1
      }
    }
    violations.push({
      file: relPath,
      line,
      rule: 'bundle-non-latin1-script',
      message: `Bundle contains 2-byte non-Latin-1 code unit U+${firstNonLatin1Code.toString(16).toUpperCase().padStart(4, '0')}; set Rolldown output.charset: 'ascii' so V8 allocates single-byte SeqOneByteString scripts.`,
    })
  }

  if (text.includes('__name')) {
    const lexed = lexSource(text)
    const hit = KEEP_NAMES_RE.exec(lexed.codeText)
    if (hit) {
      violations.push({
        file: relPath,
        line: offsetToLine(lexed.lineStarts, hit.index),
        rule: 'bundle-keep-names-helper',
        message:
          'Bundle emits `__name()` keepNames helper (triggers V8 Normalize_AttributesMismatchProtoMap dictionary-mode deopt; disable keepNames).',
      })
    }
  }

  return { isLatin1, isAscii, violations }
}

function defaultRunRuntimeProbe(
  rootDir: string,
  target: BundleProbeTarget,
): BundleRuntimeProbeResult {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-v8-bundle-'))
  const logFile = path.join(tmpDir, 'maps.log')
  try {
    const absTarget = path.resolve(rootDir, target.file)
    const res = spawnSync(
      process.execPath,
      [
        '--trace-deopt',
        '--trace-deopt-verbose',
        '--trace-file-names',
        '--log-code',
        '--log-ic',
        '--log-maps',
        '--no-logfile-per-isolate',
        `--logfile=${logFile}`,
        absTarget,
        ...target.args,
      ],
      {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 15_000,
      },
    )
    const mapLog = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
    return {
      status: res.status ?? 1,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      mapLog,
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function analyzeV8RuntimeProbeOutput(
  targetFile: string,
  probe: BundleRuntimeProbeResult,
  rootDir = REPO_ROOT,
): {
  normalizeProtoMapCount: number
  megamorphicIcCount: number
  vendoredMegamorphicIcCount: number
  bundleDeoptCount: number
  vendoredBundleDeoptCount: number
  violations: BundleV8Violation[]
} {
  const violations: BundleV8Violation[] = []
  if (probe.status !== 0) {
    violations.push({
      file: targetFile,
      line: 1,
      rule: 'v8-probe-failed',
      message: `Runtime V8 proof probe exited with status ${probe.status}: ${(probe.stderr || probe.stdout).trim().slice(0, 200)}`,
    })
  }

  const combinedTrace = `${probe.stdout}\n${probe.stderr}`
  const highOnly: ReadonlySet<DeoptSeverity> = new Set(['high'])

  const mapFindings = parseV8MapLog(probe.mapLog, {
    defaultFile: targetFile,
    rootDir,
  })
  const projectMapFindings = filterProjectFindings(mapFindings, {
    include: [],
    ignore: ['node_modules/'],
    severities: highOnly,
  })

  const deoptFindings = filterProjectFindings(
    parseV8TraceDeopt(combinedTrace, { rootDir }),
    {
      include: [],
      ignore: ['node_modules/'],
      severities: highOnly,
    },
  )

  const icFindings = filterProjectFindings(
    parseV8TraceIc(`${combinedTrace}\n${probe.mapLog}`, { rootDir }),
    {
      include: [],
      ignore: ['node_modules/'],
      severities: highOnly,
    },
  )

  const seen = new Set<string>()
  const sectionCache = new Map<string, readonly string[]>()
  let normalizeProtoMapCount = 0
  let bundleDeoptCount = 0
  let vendoredBundleDeoptCount = 0
  let megamorphicIcCount = 0
  let vendoredMegamorphicIcCount = 0

  const recordUnique = (
    list: readonly DeoptFinding[],
    rule: BundleV8ProofRule,
    checkVendored: boolean,
  ): { authored: number; vendored: number } => {
    let authored = 0
    let vendored = 0
    for (let i = 0, { length } = list; i < length; i += 1) {
      const f = list[i]!
      const key = `${rule}:${f.file}:${f.line}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      if (
        checkVendored &&
        isLineInVendoredBundleSection(rootDir, f.file, f.line, sectionCache)
      ) {
        vendored += 1
        continue
      }
      authored += 1
      violations.push({
        file: f.file,
        line: f.line,
        rule,
        message: `${f.issue}: ${f.detail}`,
      })
    }
    return { authored, vendored }
  }

  normalizeProtoMapCount = recordUnique(
    projectMapFindings,
    'v8-normalize-proto-map',
    false,
  ).authored
  const deoptStats = recordUnique(deoptFindings, 'v8-bundle-deopt', true)
  bundleDeoptCount = deoptStats.authored
  vendoredBundleDeoptCount = deoptStats.vendored
  const icStats = recordUnique(icFindings, 'v8-megamorphic-ic', true)
  megamorphicIcCount = icStats.authored
  vendoredMegamorphicIcCount = icStats.vendored

  return {
    normalizeProtoMapCount,
    megamorphicIcCount,
    vendoredMegamorphicIcCount,
    bundleDeoptCount,
    vendoredBundleDeoptCount,
    violations,
  }
}

export function checkBundleV8Proof(
  rootDir = REPO_ROOT,
  options: {
    bundlePaths?: readonly string[]
    probeTargets?: readonly BundleProbeTarget[]
    staticOnly?: boolean
    runProbe?: (
      rootDir: string,
      target: BundleProbeTarget,
    ) => BundleRuntimeProbeResult
  } = {},
): BundleV8ProofSummary {
  const bundles = options.bundlePaths
    ? [...options.bundlePaths].map(toPosix).toSorted()
    : discoverBuiltBundles(rootDir)
  const violations: BundleV8Violation[] = []
  let latin1Bundles = 0
  let asciiBundles = 0
  let keepNamesClean = true

  for (let i = 0, { length } = bundles; i < length; i += 1) {
    const rel = bundles[i]!
    const abs = path.resolve(rootDir, rel)
    if (!existsSync(abs)) {
      continue
    }
    const res = checkBundleStaticV8Proof(rel, readFileSync(abs, 'utf8'))
    if (res.isLatin1) {
      latin1Bundles += 1
    }
    if (res.isAscii) {
      asciiBundles += 1
    }
    for (let j = 0, vLen = res.violations.length; j < vLen; j += 1) {
      const v = res.violations[j]!
      if (v.rule === 'bundle-keep-names-helper') {
        keepNamesClean = false
      }
      violations.push(v)
    }
  }

  let probedTargets = 0
  let normalizeProtoMapCount = 0
  let megamorphicIcCount = 0
  let vendoredMegamorphicIcCount = 0
  let bundleDeoptCount = 0
  let vendoredBundleDeoptCount = 0

  if (!options.staticOnly) {
    const targets = options.probeTargets ?? DEFAULT_RUNTIME_PROBES
    const runProbe = options.runProbe ?? defaultRunRuntimeProbe
    for (let i = 0, { length } = targets; i < length; i += 1) {
      const target = targets[i]!
      if (!existsSync(path.resolve(rootDir, target.file))) {
        continue
      }
      probedTargets += 1
      const probeResult = runProbe(rootDir, target)
      const analyzed = analyzeV8RuntimeProbeOutput(
        target.file,
        probeResult,
        rootDir,
      )
      normalizeProtoMapCount += analyzed.normalizeProtoMapCount
      megamorphicIcCount += analyzed.megamorphicIcCount
      vendoredMegamorphicIcCount += analyzed.vendoredMegamorphicIcCount
      bundleDeoptCount += analyzed.bundleDeoptCount
      vendoredBundleDeoptCount += analyzed.vendoredBundleDeoptCount
      violations.push(...analyzed.violations)
    }
  }

  return {
    ok: violations.length === 0,
    checkedBundles: bundles.length,
    probedTargets,
    latin1Bundles,
    asciiBundles,
    keepNamesClean,
    normalizeProtoMapCount,
    megamorphicIcCount,
    vendoredMegamorphicIcCount,
    bundleDeoptCount,
    vendoredBundleDeoptCount,
    violations,
  }
}

export function runCheckBundleV8ProofCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const staticOnly = args.includes('--static-only')
  const summary = checkBundleV8Proof(rootDir, { staticOnly })
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `V8 bundle proof passed (${summary.checkedBundles} bundle(s), ${summary.latin1Bundles}/${summary.checkedBundles} Latin-1, ${summary.probedTargets} runtime probe(s), 0 Normalize_AttributesMismatchProtoMap, 0 __name(), 0 megamorphic IC).`,
    )
  } else {
    for (let i = 0, { length } = summary.violations; i < length; i += 1) {
      const v = summary.violations[i]!
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Prove built bundles have zero __name() helpers, single-byte Latin-1 encoding, zero Normalize_AttributesMismatchProtoMap, and zero megamorphic IC regressions via Node V8 trace/map logs',
  help: 'Usage: node check-bundle-v8-proof.mts [--static-only] [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCheckBundleV8ProofCli(process.argv.slice(2)), SCRIPT_META)
}
