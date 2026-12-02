#!/usr/bin/env node
/**
 * @file Enforce public-surface hygiene on committed documentation (`README.md`,
 *   `docs/`, `agents/`): block personal filesystem paths, private Slack/Linear
 *   references, and AI attribution trailers.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface PublicSurfaceViolation {
  file: string
  line: number
  rule: 'personal-path-leak' | 'private-work-url' | 'ai-attribution-trailer'
  message: string
}

export interface PublicSurfaceSummary {
  ok: boolean
  scannedFiles: number
  violations: PublicSurfaceViolation[]
}

const PERSONAL_PATH_RE =
  /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)(?!(?:example|user|dev|alice|bob|you|runner|placeholder|<))[a-zA-Z0-9._-]+(?:\/|\\)/u
const PRIVATE_WORK_URL_RE =
  /\b(?:slack\.com\/archives\/|linear\.app\/[a-zA-Z0-9_-]+\/issue\/)/iu
const AI_ATTRIBUTION_RE =
  /^\s*(?:Co-Authored-By|Signed-off-by)\s*:\s*(?:Claude|ChatGPT|Copilot|GPT|Gemini|Anthropic|OpenAI)\b/iu

const PUBLIC_SURFACE_PREFILTER_RE =
  /\/Users\/|\/home\/|[A-Z]:\\Users\\|slack\.com\/archives\/|linear\.app\/|Co-Authored-By|Signed-off-by/iu

export function scanPublicSurfaceText(
  relPath: string,
  text: string,
): PublicSurfaceViolation[] {
  if (!PUBLIC_SURFACE_PREFILTER_RE.test(text)) {
    return []
  }
  const lines = text.split('\n')
  const violations: PublicSurfaceViolation[] = []
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (PERSONAL_PATH_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'personal-path-leak',
        message:
          'Personal filesystem path found in public documentation; use `<repo-root>` or `/Users/example/...`.',
      })
    }
    if (PRIVATE_WORK_URL_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'private-work-url',
        message:
          'Private Slack archive or Linear issue URL found in public documentation.',
      })
    }
    if (AI_ATTRIBUTION_RE.test(line)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'ai-attribution-trailer',
        message: 'AI attribution trailer is forbidden on public surfaces.',
      })
    }
  }
  return violations
}

export function checkPublicSurface(
  rootDir = REPO_ROOT,
  relPaths: readonly string[] = ['README.md', 'docs', 'agents'],
): PublicSurfaceSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  for (const rel of relPaths) {
    const normalized = toPosix(rel)
    if (normalized.endsWith('.md')) {
      const exists = index
        ? index.fileSet.has(normalized)
        : existsSync(path.resolve(rootDir, rel))
      if (exists) {
        files.push(normalized)
      }
    } else if (index) {
      collectFiles(
        rootDir,
        path.resolve(rootDir, rel),
        candidate => candidate.endsWith('.md'),
        files,
      )
    } else {
      const abs = path.resolve(rootDir, rel)
      if (existsSync(abs)) {
        collectFiles(
          rootDir,
          abs,
          candidate => candidate.endsWith('.md'),
          files,
        )
      }
    }
  }
  const unique = [...new Set(files)].toSorted()
  const cleanScope = openCleanBlobScope(rootDir, index, 'public-surface')
  const violations: PublicSurfaceViolation[] = []
  for (const relFile of unique) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    const hits = scanPublicSurfaceText(
      relFile,
      readTextCached(rootDir, relFile),
    )
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: unique.length,
    violations,
  }
}

export function runCheckPublicSurfaceCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPublicSurface(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Public surface check passed (${summary.scannedFiles} markdown file(s) scanned).`,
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
    'Scan public markdown surfaces for personal filesystem paths, private Slack/Linear URLs, and AI attribution trailers',
  help: 'Usage: node check-public-surface.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPublicSurfaceCli, meta)
}
