/**
 * @file Warm resident pre-edit Code-is-Law engine for `vowen-daemon`, hooks,
 *   and MCP tools. Keeps `RepoFileIndex`, `blob-cache`, manifest rules, and
 *   the compiled 40-rule source-invariant + Rolldown engines hot in memory for
 *   sub-5ms incremental verdicts plus ready-to-apply auto-fix patches.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { loadCleanBlobCache } from './blob-cache.mts'
import { getGitDirtyFiles } from './git-index.mts'
import type { CleanBlobCacheState } from './blob-cache.mts'
import { checkRolldownConfigText } from './check-rolldown-config.mts'
import { evaluateFileWrite } from './check-shell-hook.mts'
import {
  DEFAULT_OUTPUTS_MANIFEST,
  loadOutputsManifest,
} from './outputs-manifest.mts'
import type { OutputDirRule } from './outputs-manifest.mts'
import { buildRepoFileIndex, toPosix } from './shared.mts'
import type { RepoFileIndex } from './shared.mts'
import {
  SOURCE_INVARIANT_RULES,
  checkSourceInvariantsText,
  fixSourceInvariantsText,
} from './source-invariants.mts'
import type {
  AppliedSourceFix,
  SkippedSourceFix,
} from './source-invariants.mts'

export interface PreEditViolation {
  readonly source: 'write-guard' | 'source-invariants' | 'rolldown-config'
  readonly rule: string
  readonly line: number
  readonly message: string
}

export interface PreEditAutoFix {
  readonly canFix: boolean
  readonly fixedContent?: string
  readonly patch?: string
  readonly fixes: readonly AppliedSourceFix[]
  readonly skipped: readonly SkippedSourceFix[]
}

export interface PreEditRequest {
  readonly rootDir: string
  readonly filePath: string
  readonly content: string
  readonly includePatch?: boolean
  readonly warnOnly?: boolean
}

export interface PreEditVerdict {
  readonly ok: boolean
  readonly decision: 'allow' | 'block' | 'warn'
  readonly filePath: string
  readonly elapsedMs: number
  readonly warmRepo: boolean
  readonly violations: readonly PreEditViolation[]
  readonly autoFix: PreEditAutoFix
}

export interface WarmRepoContext {
  readonly rootDir: string
  readonly warmedAt: number
  readonly index: RepoFileIndex
  readonly cleanBlobs: CleanBlobCacheState
  readonly scriptOutputs: readonly string[]
  readonly outputDirs: readonly OutputDirRule[]
}

export interface WarmLawEngineStatus {
  readonly warmRepos: readonly string[]
  readonly sourceInvariantRules: number
  readonly evaluations: number
  readonly lastElapsedMs: number
  readonly maxElapsedMs: number
}

export interface WarmLawEngine {
  warmRepo(rootDir: string): WarmRepoContext
  invalidateRepo(rootDir: string): boolean
  evaluatePreEdit(request: PreEditRequest): PreEditVerdict
  status(): WarmLawEngineStatus
}

const JS_TS_EXT_RE = /\.[cm]?[jt]s$/u
const SKIP_INVARIANT_RE =
  /(?:\/vendor\/|\.(?:generated|validator|test|spec|d)\.[cm]?[jt]s$|(?:^|\/)(?:source-invariants(?:-rules(?:-extra|-extended|-pass\d+)?|-fix(?:-helpers|-extra|-pass\d+)?)?|check-code-hygiene)\.mts$)/u
const ROLLDOWN_FILE_RE =
  /(?:^|\/)(?:(?:rolldown|rollup)(?:\.[^.]+)*\.config\.(?:mts|ts|mjs|js)|\.config\/rolldown\/.+|packages\/pasta\/rolldown\/(?:plugins|reference)\/.+|packages\/pasta\/rolldown\/config\.mts|scripts\/build\/(?:dist|vpg\/action)\.mts)$/u

function normalizeRelPath(rootDir: string, filePath: string): string {
  const trimmed = filePath.trim()
  if (!trimmed) {
    return ''
  }
  if (path.isAbsolute(trimmed)) {
    return toPosix(path.relative(rootDir, trimmed))
  }
  return toPosix(trimmed).replace(/^\.\//u, '')
}

function loadManifestSafely(rootDir: string): {
  scriptOutputs: readonly string[]
  outputDirs: readonly OutputDirRule[]
} {
  if (!existsSync(path.resolve(rootDir, DEFAULT_OUTPUTS_MANIFEST))) {
    return { scriptOutputs: [], outputDirs: [] }
  }
  try {
    const manifest = loadOutputsManifest(rootDir)
    return {
      scriptOutputs: manifest.outputs.map(entry => entry.output),
      outputDirs: manifest.outputDirs ?? [],
    }
  } catch {
    return { scriptOutputs: [], outputDirs: [] }
  }
}

export function createWarmLawEngine(): WarmLawEngine {
  const repos = new Map<string, WarmRepoContext>()
  let evaluations = 0
  let lastElapsedMs = 0
  let maxElapsedMs = 0
  let jitWarmed = false

  const ensureJitWarmed = (): void => {
    if (jitWarmed) {
      return
    }
    jitWarmed = true
    const sample = 'const n = parseInt("1", 10)\n'
    // Run twice so V8 tiers up compiled regexes from bytecode to native code.
    checkSourceInvariantsText('src/_warm.mts', sample)
    checkSourceInvariantsText('src/_warm.mts', sample)
    fixSourceInvariantsText('src/_warm.mts', sample, { includePatch: true })
    fixSourceInvariantsText('src/_warm.mts', sample, { includePatch: true })
  }

  const warmRepo = (rootDir: string): WarmRepoContext => {
    ensureJitWarmed()
    const resolved = path.resolve(rootDir)
    const index = buildRepoFileIndex(resolved)
    index.dirtyFiles = getGitDirtyFiles(resolved)
    const cleanBlobs = loadCleanBlobCache(resolved)
    index.cleanBlobs = cleanBlobs
    const manifest = loadManifestSafely(resolved)
    const ctx: WarmRepoContext = {
      rootDir: resolved,
      warmedAt: Date.now(),
      index,
      cleanBlobs,
      scriptOutputs: manifest.scriptOutputs,
      outputDirs: manifest.outputDirs,
    }
    repos.set(resolved, ctx)
    return ctx
  }

  const getOrLoadManifest = (
    rootDir: string,
  ): {
    warmRepo: boolean
    scriptOutputs: readonly string[]
    outputDirs: readonly OutputDirRule[]
  } => {
    const resolved = path.resolve(rootDir)
    const existing = repos.get(resolved)
    if (existing) {
      return {
        warmRepo: true,
        scriptOutputs: existing.scriptOutputs,
        outputDirs: existing.outputDirs,
      }
    }
    const manifest = loadManifestSafely(resolved)
    return { warmRepo: false, ...manifest }
  }

  return {
    warmRepo,
    invalidateRepo(rootDir: string): boolean {
      return repos.delete(path.resolve(rootDir))
    },
    evaluatePreEdit(request: PreEditRequest): PreEditVerdict {
      const t0 = performance.now()
      const resolvedRoot = path.resolve(request.rootDir)
      const relPath = normalizeRelPath(resolvedRoot, request.filePath)
      const manifest = getOrLoadManifest(resolvedRoot)
      const violations: PreEditViolation[] = []

      // 1. Write guard (generated outputs + timeless docs)
      const writeEval = evaluateFileWrite(relPath, {
        rootDir: resolvedRoot,
        content: request.content,
        scriptOutputs: manifest.scriptOutputs,
        outputDirs: manifest.outputDirs,
        warnOnly: request.warnOnly,
        skipCodeChecks: true,
      })
      for (let i = 0, { length } = writeEval.violations; i < length; i += 1) {
        const v = writeEval.violations[i]!
        violations.push({
          source: 'write-guard',
          rule: v.rule,
          line: 1,
          message: `${v.message} ${v.guidance}`.trim(),
        })
      }

      // 2. 40-rule lexer-backed source invariants
      const isJsTs =
        JS_TS_EXT_RE.test(relPath) && !SKIP_INVARIANT_RE.test(relPath)
      if (isJsTs) {
        const invHits = checkSourceInvariantsText(relPath, request.content)
        for (let i = 0, { length } = invHits; i < length; i += 1) {
          const hit = invHits[i]!
          violations.push({
            source: 'source-invariants',
            rule: hit.rule,
            line: hit.line,
            message: hit.message,
          })
        }
      }

      // 3. Rolldown config / plugin filter hygiene
      if (ROLLDOWN_FILE_RE.test(relPath)) {
        const rdHits = checkRolldownConfigText(relPath, request.content)
        for (let i = 0, { length } = rdHits; i < length; i += 1) {
          const hit = rdHits[i]!
          violations.push({
            source: 'rolldown-config',
            rule: hit.rule,
            line: hit.line,
            message: hit.message,
          })
        }
      }

      // 4. Ready-to-apply deterministic auto-fix patch
      let autoFix: PreEditAutoFix = {
        canFix: false,
        fixes: [],
        skipped: [],
      }
      if (isJsTs && violations.some(v => v.source === 'source-invariants')) {
        const fixRes = fixSourceInvariantsText(relPath, request.content, {
          includePatch: request.includePatch ?? true,
        })
        autoFix = {
          canFix: fixRes.changed,
          ...(fixRes.changed ? { fixedContent: fixRes.output } : {}),
          ...(fixRes.patch ? { patch: fixRes.patch } : {}),
          fixes: fixRes.fixes,
          skipped: fixRes.skipped,
        }
      }

      const elapsedMs = Number((performance.now() - t0).toFixed(3))
      evaluations += 1
      lastElapsedMs = elapsedMs
      if (elapsedMs > maxElapsedMs) {
        maxElapsedMs = elapsedMs
      }

      const ok = violations.length === 0
      const decision: 'allow' | 'block' | 'warn' = ok
        ? 'allow'
        : request.warnOnly
          ? 'warn'
          : 'block'

      return {
        ok,
        decision,
        filePath: relPath,
        elapsedMs,
        warmRepo: manifest.warmRepo,
        violations,
        autoFix,
      }
    },
    status(): WarmLawEngineStatus {
      return {
        warmRepos: [...repos.keys()].toSorted(),
        sourceInvariantRules: SOURCE_INVARIANT_RULES.length,
        evaluations,
        lastElapsedMs,
        maxElapsedMs,
      }
    },
  }
}
