#!/usr/bin/env node
/* Validate bridge discovery and exports without activating OpenCode plugins. */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'

import { errorMessage } from './_shared/utils.mts'
import { debugNs } from './debug.mts'
// prefer-async-spawn: sync-required -- inspection runs in the sync check flow
import { spawnSync } from 'node:child_process'

import { openCodeMajorVersion } from '../ai/balancer/opencode/version.mts'
import { ADAPTERS } from '../gen/harness-adapters.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptResult } from '../process/script-result.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Where OpenCode looks, and the only extensions it will open.
 */
export const BRIDGE_REL = '.opencode/plugins/vowen-guards.ts'
export const LOADABLE_EXTENSIONS: readonly string[] = ['.js', '.ts']

export interface BridgeFinding {
  ok: boolean
  reason?: string | undefined
}

/**
 * Whether the destination filename is one OpenCode will open at all.
 *
 * `.mts` is the vowen's own convention everywhere else, which is exactly what
 * makes this worth asserting: the correct-looking choice is the broken one.
 */
export function extensionIsLoadable(dest: string): BridgeFinding {
  const ext = path.extname(dest)
  if (LOADABLE_EXTENSIONS.includes(ext)) {
    return { ok: true }
  }
  return {
    ok: false,
    reason: `${dest} uses '${ext}'; OpenCode opens only ${LOADABLE_EXTENSIONS.join('/')} under .opencode/plugins/, and skips anything else without an error`,
  }
}

export const PLUGIN_DIR_REL = '.opencode/plugins'

/**
 * Extensions the directory may carry that are not plugins at all. A readme
 * beside the code is fine; anything else is a file someone expects to run.
 */
export const INERT_EXTENSIONS: readonly string[] = ['.md']

/**
 * Files in the plugin directory that are neither loadable nor inert.
 *
 * Auto-discovery globs `{plugin,plugins}/*.{ts,js}` and nothing else, so a
 * `.tsx` plugin sits in the right directory, compiles, lints, and is never
 * opened. The directory holds `.ts`/`.js` plugins and documentation, and the
 * rule is the whole enforcement: there is no declaration that buys an
 * exception, because a plugin no glob reaches is a plugin no reader can tell
 * is dead.
 */
export function undiscoverablePluginFindings(
  files: readonly string[],
): string[] {
  const findings: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const ext = path.extname(file)
    if (LOADABLE_EXTENSIONS.includes(ext) || INERT_EXTENSIONS.includes(ext)) {
      continue
    }
    findings.push(
      `${PLUGIN_DIR_REL}/${file} is never loaded; OpenCode opens only ${LOADABLE_EXTENSIONS.join('/')} there, so write it as ${LOADABLE_EXTENSIONS.join('/')} or move it out`,
    )
  }
  return findings
}

/**
 * Whether the module's DEFAULT export is a v2 plugin object.
 *
 * Inspects the real export rather than scanning source text: a regex over the
 * file would drift from what OpenCode actually validates, and the module is
 * safe to import because `setup` runs only when OpenCode calls it.
 */
export function exportShapeIsValid(
  mod: unknown,
  options: { major?: 1 | 2 | undefined } = {},
): BridgeFinding {
  const major = options.major ?? 2
  const entry = major === 1 ? 'server' : 'setup'
  const candidate = (mod as { default?: unknown | undefined } | undefined)
    ?.default
  if (candidate === undefined) {
    return {
      ok: false,
      reason:
        'no default export; OpenCode reads the default and reports a named-only plugin as (failed)',
    }
  }
  if (typeof candidate !== 'object' || candidate === null) {
    return {
      ok: false,
      reason: `default export is ${typeof candidate}; v2 requires an object, and a v1 function fails schema validation with Expected object at ["default"]`,
    }
  }
  if (typeof (candidate as Record<string, unknown>)[entry] !== 'function') {
    return {
      ok: false,
      reason: `OpenCode ${major} requires ${entry}() on the default plugin object.`,
    }
  }
  if (
    major === 1 &&
    (typeof (candidate as Record<string, unknown>)['id'] !== 'string' ||
      !(candidate as { id: string }).id.trim())
  ) {
    return {
      ok: false,
      reason: 'OpenCode 1 requires a non-empty id on a file plugin.',
    }
  }

  return { ok: true }
}

export type OpenCodeProbeResult =
  | { status: 'missing' }
  | { status: 'probe-failed'; exitCode: number | null; stderr: string }
  | { status: 'unsupported'; stdout: string }
  | { status: 'static-only'; major: 1 | 2 }

export function probeOpenCodeInspection(): OpenCodeProbeResult {
  const result = spawnSync('opencode', ['--version'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (
    result.error &&
    'code' in result.error &&
    result.error.code === 'ENOENT'
  ) {
    return { status: 'missing' }
  }
  if (result.error || result.status !== 0) {
    return {
      status: 'probe-failed',
      exitCode: result.status,
      stderr: String(result.stderr ?? '').trim(),
    }
  }
  try {
    return { status: 'static-only', major: openCodeMajorVersion(result.stdout) }
  } catch {
    return { status: 'unsupported', stdout: String(result.stdout ?? '').trim() }
  }
}

/**
 * `undefined` for `missing`/`static-only`; those report through other findings.
 */
export function inspectionFinding(
  inspection: OpenCodeProbeResult,
): string | undefined {
  if (inspection.status === 'probe-failed') {
    return `OpenCode --version exited non-zero. Where: guard bridge check. Saw: exit ${String(inspection.exitCode)}${inspection.stderr ? ` — ${inspection.stderr}` : ''}; wanted exit 0. Fix: repair the OpenCode installation and rerun this check.`
  }
  if (inspection.status === 'unsupported') {
    return `OpenCode reported an unsupported version. Where: guard bridge check. Saw: ${JSON.stringify(inspection.stdout)}; wanted major 1 or 2. Fix: install a supported OpenCode release and rerun this check.`
  }
  return undefined
}

export async function main(): Promise<ScriptResult> {
  const bridge = path.join(REPO_ROOT, BRIDGE_REL)
  const findings: string[] = []
  const inspection = probeOpenCodeInspection()

  // Assert what the GENERATOR emits, not a constant in this file. Checking a
  // hardcoded '.ts' would be a tautology that can never fail — and the
  // extension regression is precisely a generator change.
  const emitted = ADAPTERS.filter(a =>
    a.dest.startsWith('.opencode/plugins/vowen-guards.'),
  )
  if (emitted.length === 0) {
    findings.push(
      'no adapter emits .opencode/plugins/vowen-guards.*; the bridge is never written',
    )
  }
  for (let i = 0, { length } = emitted; i < length; i += 1) {
    const ext = extensionIsLoadable(emitted[i]!.dest)
    if (!ext.ok) {
      findings.push(ext.reason!)
    }
  }
  if (!existsSync(bridge)) {
    findings.push(
      `${BRIDGE_REL} is missing; every vowen guard is absent from an OpenCode session`,
    )
  } else {
    let mod: unknown
    try {
      mod = await import(pathToFileURL(bridge).href)
    } catch (e) {
      mod = undefined
      findings.push(`${BRIDGE_REL} does not import: ${errorMessage(e)}`)
    }
    if (mod !== undefined) {
      const majors: ReadonlyArray<1 | 2> =
        inspection.status === 'static-only' ? [inspection.major] : [1, 2]
      for (let i = 0, { length } = majors; i < length; i += 1) {
        const major = majors[i]!
        const shape = exportShapeIsValid(mod, { major })
        if (!shape.ok) {
          findings.push(shape.reason!)
        }
      }
    }
  }
  const pluginDir = path.join(REPO_ROOT, PLUGIN_DIR_REL)
  if (existsSync(pluginDir)) {
    findings.push(...undiscoverablePluginFindings(readdirSync(pluginDir)))
  }

  const probeFinding = inspectionFinding(inspection)
  if (probeFinding !== undefined) {
    findings.push(probeFinding)
  }
  debugNs(
    'vowen:check',
    'OpenCode inspection: %o; live plugin loading is not exercised.',
    inspection,
  )

  if (findings.length > 0) {
    for (let i = 0, { length } = findings; i < length; i += 1) {
      const finding = findings[i]!
      logger.error(`  ${finding}`)
    }
    process.exitCode = 1
    return {
      exitCode: 1,
      data: { inspection, liveVerified: false },
      error: findings.join('\n'),
    }
  }
  debugNs(
    'vowen:check',
    '[check-opencode-guard-bridge-is-loadable] static bridge checks passed.',
  )
  return { exitCode: 0, data: { inspection, liveVerified: false } }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Validate OpenCode bridge discovery and exports without loading plugins.',
  help: 'Usage: node .vowen/scripts/check/opencode-guard-bridge-is-loadable.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  // Wrapped: the CJS bundle target has no top-level await.
  void (async () => {
    await runMain(() => main(), SCRIPT_META)
  })()
}
