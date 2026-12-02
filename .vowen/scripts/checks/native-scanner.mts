/**
 * @file Native Rust parallel multi-pattern repository pre-scanner bridge.
 *   Resolves `vowen-scan` via a 3-tier chain:
 *
 *   1. Explicit `VOWEN_SCAN_BIN` env override or installed
 *      `@vowen/scan-<platform>` optionalDependency binary.
 *   2. Cached local build (`.cache/vowen/vowen-scan` or Cargo release target)
 *      compiled lazily from `packages/check/native/src/bin/vowen-scan.rs` (zero
 *      crates, `#![forbid(unsafe_code)]`, offline-safe).
 *   3. Pure-JS fallback (`undefined`) when neither prebuilt binary nor `rustc` is
 *      available.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import {
  DENIED_DOMAINS,
  DENIED_FILENAMES,
  TAZE_FAST_NPM_META_HOST,
} from '../../../packages/ai/catalog/hooks/vowen/shared/denied-domains.mts'
import { REPO_SNAPSHOT_KEY } from './repo-snapshot.mts'

const SCANNER_SRC_REL = 'packages/check/native/src/bin/vowen-scan.rs'
const SCANNER_BIN_NAME =
  process.platform === 'win32' ? 'vowen-scan.exe' : 'vowen-scan'
const SCANNER_BIN_REL = `.cache/vowen/${SCANNER_BIN_NAME}`
const CARGO_RELEASE_BIN_REL = `.cache/vowen/cargo-target/release/${SCANNER_BIN_NAME}`

const require = createRequire(import.meta.url)

export interface NativeTriggerRule {
  readonly id: string
  readonly kind: 'I' | 'R' | 'X'
  readonly needles: readonly string[]
}

function toHex(text: string): string {
  return Buffer.from(text, 'utf8').toString('hex')
}

export function buildCanonicalTriggerRules(): readonly NativeTriggerRule[] {
  const deniedNeedles = [
    ...DENIED_DOMAINS.map(entry => entry.host),
    ...DENIED_FILENAMES.map(entry => entry.name),
    '"allowDomains"',
  ]
  return [
    { id: 'taze', kind: 'R', needles: [TAZE_FAST_NPM_META_HOST] },
    { id: 'honeypot', kind: 'R', needles: ['wh:'] },
    { id: 'config-refs', kind: 'R', needles: ['.config'] },
    {
      id: 'suppressed',
      kind: 'R',
      needles: ['eslint-disable', 'oxlint-disable'],
    },
    { id: 'pnpm-bare-dash', kind: 'R', needles: ['pnpm'] },
    { id: 'url-scheme', kind: 'R', needles: ['://'] },
    {
      id: 'private-paths',
      kind: 'I',
      needles: ['.claude/plans/', '.claude/reports/', '/users/', 'socket-'],
    },
    {
      id: 'xcode-git',
      kind: 'X',
      needles: [
        toHex('Applications/Xcode.app'),
        toHex('\\u'),
        toHex('\\x'),
        toHex('\\\n'),
        toHex('\\\r'),
      ],
    },
    { id: 'denied-domains', kind: 'I', needles: deniedNeedles },
  ]
}

function detectPlatformSlug(): string | undefined {
  const { arch, platform } = process
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return `darwin-${arch}`
  }
  if (platform === 'win32' && (arch === 'arm64' || arch === 'x64')) {
    return `win32-${arch}`
  }
  if (platform === 'linux' && (arch === 'arm64' || arch === 'x64')) {
    const report = process.report?.getReport?.() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined
    const isMusl = !report?.header?.glibcVersionRuntime
    return isMusl ? `linux-${arch}-musl` : `linux-${arch}`
  }
  return undefined
}

function resolvePrebuiltScannerBinary(): string | undefined {
  const override = process.env['VOWEN_SCAN_BIN']
  if (override && existsSync(override)) {
    return override
  }
  const slug = detectPlatformSlug()
  if (!slug) {
    return undefined
  }
  try {
    const pkgJsonPath = require.resolve(`@vowen/scan-${slug}/package.json`)
    const candidate = path.join(path.dirname(pkgJsonPath), SCANNER_BIN_NAME)
    if (existsSync(candidate)) {
      return candidate
    }
  } catch {
    // Optional prebuilt platform package is not installed; fall through.
  }
  return undefined
}

function isFreshBinary(binPath: string, srcMtimeMs: number): boolean {
  if (!existsSync(binPath)) {
    return false
  }
  try {
    const st = statSync(binPath)
    return st.mtimeMs >= srcMtimeMs && st.size > 0
  } catch {
    return false
  }
}

export function ensureNativeScannerBinary(
  repoRoot: string,
): string | undefined {
  const prebuilt = resolvePrebuiltScannerBinary()
  if (prebuilt) {
    return prebuilt
  }
  const srcPath = path.join(repoRoot, SCANNER_SRC_REL)
  if (!existsSync(srcPath)) {
    return undefined
  }
  const binPath = path.join(repoRoot, SCANNER_BIN_REL)
  const cargoBinPath = path.join(repoRoot, CARGO_RELEASE_BIN_REL)
  try {
    const srcMtimeMs = statSync(srcPath).mtimeMs
    if (isFreshBinary(cargoBinPath, srcMtimeMs)) {
      return cargoBinPath
    }
    if (isFreshBinary(binPath, srcMtimeMs)) {
      return binPath
    }
    mkdirSync(path.dirname(binPath), { recursive: true })
    const res = spawnSync(
      'rustc',
      [
        '-C',
        'opt-level=3',
        '-C',
        'lto',
        '-C',
        'target-cpu=native',
        '-o',
        binPath,
        srcPath,
      ],
      { encoding: 'utf8', timeout: 30_000 },
    )
    if (res.status === 0 && existsSync(binPath)) {
      return binPath
    }
  } catch {
    return undefined
  }
  return undefined
}

export function runNativeTriggerScan(
  repoRoot: string,
  trackedFiles: readonly string[],
  rules: readonly NativeTriggerRule[] = buildCanonicalTriggerRules(),
): Record<string, string[]> | undefined {
  if (trackedFiles.length === 0 || rules.length === 0) {
    return undefined
  }
  const binPath = ensureNativeScannerBinary(repoRoot)
  if (!binPath) {
    return undefined
  }
  const ruleLines: string[] = []
  const matches: Record<string, string[]> = Object.create(null)
  for (let i = 0, { length } = rules; i < length; i += 1) {
    const rule = rules[i]!
    matches[rule.id] = []
    ruleLines.push(`${rule.kind}\t${rule.id}\t${rule.needles.join('\t')}`)
  }
  const input = `${ruleLines.join('\n')}\n---\n${trackedFiles.join('\n')}\n`
  try {
    const res = spawnSync(binPath, [repoRoot], {
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    })
    if (res.status !== 0 || typeof res.stdout !== 'string') {
      return undefined
    }
    const lines = res.stdout.split('\n')
    for (let i = 0, { length } = lines; i < length; i += 1) {
      const line = lines[i]!
      if (!line) {
        continue
      }
      const tab = line.indexOf('\t')
      if (tab < 1) {
        continue
      }
      const id = line.slice(0, tab)
      const rel = line.slice(tab + 1)
      const bucket = matches[id]
      if (bucket && rel) {
        bucket.push(rel)
      }
    }
    for (const key of Object.keys(matches)) {
      matches[key]!.sort()
    }
    return matches
  } catch {
    return undefined
  }
}

export function getNativeTriggerFiles(
  ruleId: string,
  repoRoot: string,
): readonly string[] | undefined {
  const snap = (globalThis as Record<PropertyKey, unknown>)[
    REPO_SNAPSHOT_KEY
  ] as
    | {
        root?: string
        triggerMatches?: Readonly<Record<string, readonly string[]>>
      }
    | undefined
  if (!snap || !snap.triggerMatches) {
    return undefined
  }
  if (snap.root && path.resolve(snap.root) !== path.resolve(repoRoot)) {
    return undefined
  }
  return snap.triggerMatches[ruleId]
}
