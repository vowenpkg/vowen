#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from './_shared/paths.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const SOURCE_ROOTS = [
  'scripts/vowen',
  'scripts/repo',
  'template/base/conditional',
  'template/base/universal/scripts',
  'packages/ai/catalog/skills',
] as const
const SCRATCH_OWNERS = [
  '/browser/scratch-renderer.mts',
  '/recording-ui-walkthroughs/record-walkthrough.mts',
  '/rendering-chromium-to-png/screenshot.mts',
] as const
const AUTHENTICATED_PATTERNS = [
  // Static or dynamic import followed by the removed module basename.
  /(?:from\s*|import\s*\()['"][^'"]*browser-session\.mts['"]/u,
  // Static or dynamic import followed by the removed control directory.
  /(?:from\s*|import\s*\()['"][^'"]*browser\/control\//u,
  // Static or dynamic import followed by the removed CDP module basename.
  /(?:from\s*|import\s*\()['"][^'"]*chrome-cdp\.mts['"]/u,
  /SHARED_BROWSER_PROFILE_(?:DIR|ID)/u,
  /['"]sharedAuth['"]/u,
  /(?:ai\/browser\/bridge|browser\/bridge)/u,
  /\bBROWSER_BRIDGE\w*/u,
  /\bai:drive(?::|\b)/u,
] as const
const RAW_BROWSER_PATTERNS = [
  /import[\s\S]{0,120}\b(?:BrowserContext|Page)\b[\s\S]{0,80}from ['"]playwright-core['"]/u,
  /launchPersistentContext/u,
] as const
const CONNECT_OVER_CDP_PATTERN = /chromium\.connectOverCDP/u
const PERSISTENT_PROFILE_PATTERN = /--user-data-dir/u
const DIRECT_NPM_AUTH_OPENER_PATTERNS = [
  /['"]open['"]/u,
  /['"]xdg-open['"]/u,
  /['"]rundll32(?:\.exe)?['"]/u,
] as const
// Match the npm auth entrypoints and registry login helpers that must use the bridge.
const NPM_AUTH_PATH_PATTERN =
  /\/(?:npm\/auth\/run|npm-auth(?:-cli)?|registry\/npm\/[^/]*login)\.mts$/u
const RAW_DEBUGGER_PATTERN = /\.debugger\.sendCommand\s*\(/u

export function collectAuthenticatedBrowserPlaneSourceFiles(
  root: string,
): string[] {
  const files: string[] = []
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return files
    }
    throw error
  }
  for (const entry of entries) {
    const absolute = path.join(root, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectAuthenticatedBrowserPlaneSourceFiles(absolute))
    } else if (/\.(?:js|mjs|mts|ts)$/u.test(entry.name)) {
      files.push(absolute)
    }
  }
  return files
}

export function collectAuthenticatedBrowserPlaneViolations(
  files: ReadonlyArray<{ path: string; source: string }>,
): string[] {
  return files
    .flatMap(file => {
      const normalized = normalizePath(file.path)
      if (normalized.endsWith('/authenticated-browser-plane-is-absent.mts')) {
        return []
      }
      return isAuthenticatedBrowserPlaneViolation(file, normalized)
        ? [normalized]
        : []
    })
    .toSorted()
}

export function isAuthenticatedBrowserPlaneViolation(
  file: { path: string; source: string },
  normalized: string,
): boolean {
  if (RAW_DEBUGGER_PATTERN.test(file.source)) {
    return true
  }
  if (PERSISTENT_PROFILE_PATTERN.test(file.source)) {
    return true
  }
  if (
    NPM_AUTH_PATH_PATTERN.test(normalized) &&
    DIRECT_NPM_AUTH_OPENER_PATTERNS.some(pattern => pattern.test(file.source))
  ) {
    return true
  }
  return isAuthenticatedBrowserOwnerViolation(file.source, normalized)
}

export function isAuthenticatedBrowserOwnerViolation(
  source: string,
  normalized: string,
): boolean {
  const patterns = SCRATCH_OWNERS.some(owner => normalized.endsWith(owner))
    ? AUTHENTICATED_PATTERNS
    : [...AUTHENTICATED_PATTERNS, ...RAW_BROWSER_PATTERNS]
  return (
    CONNECT_OVER_CDP_PATTERN.test(source) ||
    patterns.some(pattern => pattern.test(source))
  )
}

async function main(): Promise<void> {
  const files = SOURCE_ROOTS.flatMap(relative => {
    const root = path.join(REPO_ROOT, relative)
    return collectAuthenticatedBrowserPlaneSourceFiles(root).map(absolute => ({
      __proto__: null,
      path: path.relative(REPO_ROOT, absolute),
      source: readFileSync(absolute, 'utf8'),
    }))
  })
  const violations = collectAuthenticatedBrowserPlaneViolations(files)
  if (violations.length > 0) {
    throw new Error(
      `Unsupported browser automation found. Where: ${violations.join(', ')}. Saw: the removed Vowen bridge, persistent browser profiles, raw CDP, or direct npm auth openers; wanted Browse for the current Chrome session or agent-browser for isolated flows.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reject the removed browser bridge, persistent profiles, raw CDP, and direct auth openers',
  help: 'Usage: node .vowen/scripts/check/authenticated-browser-plane-is-absent.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
