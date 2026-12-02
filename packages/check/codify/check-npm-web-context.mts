#!/usr/bin/env node
/**
 * @file Enforce npmjs.com browser automation hygiene:
 *   1. `npm-web-prefers-context` — Browse scripts reading npmjs.com `/access`
 *      or `/settings` pages must consult `window.__context__` / `x-spiferack`
 *      (`web-context.mts` / `access-context-schema.mts`) rather than raw DOM
 *      selector scraping alone.
 *   2. `npm-handoff-must-be-cancellable` — `openNpmAuthBrowser` flows that
 *      invoke `openNativeNpmGrantUrl` must wire `cancelWait` / `AbortSignal`
 *      so `browse handoff` cannot orphan after CLI exit.
 */

import path from 'node:path'

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached, toPosix } from './shared.mts'

export interface NpmWebContextViolation {
  rule:
    | 'npm-web-prefers-context'
    | 'npm-handoff-must-be-cancellable'
    | 'npm-web-context-must-redact'
    | 'npm-placeholder-enforces-mfa-publish'
    | 'npm-ship-presets-enforce-tfa'
  file: string
  message: string
}

export interface NpmWebContextSummary {
  ok: boolean
  checkedFiles: number
  violations: NpmWebContextViolation[]
}

export function checkNpmWebContextSource(
  relPath: string,
  text: string,
): NpmWebContextViolation[] {
  const violations: NpmWebContextViolation[] = []
  const norm = toPosix(relPath)

  if (
    norm.startsWith('.vowen/scripts/registry/npm/') &&
    !norm.includes('/test/') &&
    !norm.endsWith('.test.mts')
  ) {
    const scrapesSettingsDom =
      text.includes('[id$="-repoInfo"]') ||
      (text.includes('https://www.npmjs.com') &&
        text.includes('/access') &&
        text.includes('document.querySelectorAll'))
    const usesContext =
      text.includes('web-context.mts') ||
      text.includes('access-context-schema.mts') ||
      text.includes('window.__context__') ||
      text.includes('x-spiferack')
    if (scrapesSettingsDom && !usesContext) {
      violations.push({
        rule: 'npm-web-prefers-context',
        file: norm,
        message:
          'npmjs.com settings/access Browse script must consult window.__context__ / x-spiferack (web-context.mts) instead of scraping DOM selectors alone.',
      })
    }
  }

  if (
    norm === '.vowen/scripts/npm/auth-browser-flow.mts' &&
    text.includes('openNativeNpmGrantUrl(') &&
    (!text.includes('cancelWait') || !text.includes('signal'))
  ) {
    violations.push({
      rule: 'npm-handoff-must-be-cancellable',
      file: norm,
      message:
        'openNpmAuthBrowser must wire flow.cancelWait + AbortSignal to openNativeNpmGrantUrl so browse handoff aborts when the CLI exits.',
    })
  }

  if (
    norm === '.vowen/scripts/registry/npm/web-context.mts' &&
    !text.includes('redactContext(')
  ) {
    violations.push({
      rule: 'npm-web-context-must-redact',
      file: norm,
      message:
        'web-context.mts must call redactContext() before returning or printing npm __context__ payloads.',
    })
  }

  if (
    norm === '.vowen/scripts/registry/npm/placeholder.mts' &&
    (!text.includes('enforceMfaPublish') || !text.includes('mfa=publish'))
  ) {
    violations.push({
      rule: 'npm-placeholder-enforces-mfa-publish',
      file: norm,
      message:
        'placeholder.mts must enforce mfa=publish (tfa-always-required) on newly reserved packages.',
    })
  }

  if (
    norm === 'packages/ship/presets.mts' &&
    (!text.includes('orgTfaEnforced: true') ||
      !text.includes("publishingAccess: 'tfa-always-required'"))
  ) {
    violations.push({
      rule: 'npm-ship-presets-enforce-tfa',
      file: norm,
      message:
        'packages/ship/presets.mts must enforce orgTfaEnforced: true and publishingAccess: tfa-always-required.',
    })
  }

  return violations
}

export function checkNpmWebContext(
  rootDir = REPO_ROOT,
): NpmWebContextSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const files: string[] = []
  if (index) {
    for (const rel of index.fileSet) {
      if (
        (rel.startsWith('.vowen/scripts/registry/npm/') ||
          rel === '.vowen/scripts/npm/auth-browser-flow.mts' ||
          rel === 'packages/ship/presets.mts') &&
        rel.endsWith('.mts')
      ) {
        files.push(rel)
      }
    }
  } else {
    files.push(
      '.vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts',
      '.vowen/scripts/npm/auth-browser-flow.mts',
      'packages/ship/presets.mts',
    )
  }
  const violations: NpmWebContextViolation[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    const text = readTextCached(rootDir, rel)
    violations.push(...checkNpmWebContextSource(rel, text))
  }
  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
  }
}

export function runCheckNpmWebContextCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNpmWebContext(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `npm web-context check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Enforce window.__context__ / x-spiferack usage and cancellable browse handoffs in npm browser automation',
  help: 'Usage: node check-npm-web-context.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckNpmWebContextCli, meta)
}
