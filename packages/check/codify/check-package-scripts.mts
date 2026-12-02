#!/usr/bin/env node
/**
 * @file Enforce package.json scripts and bin integrity: every local `node <file>`
 *   script referenced in package.json `scripts` must exist on disk, and every
 *   existing JS/TS `bin` entry must start with a `#!/usr/bin/env node` shebang.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { getActiveRepoFileIndex, readTextCached } from './shared.mts'

export interface PackageScriptViolation {
  script: string
  rule:
    | 'missing-script-file'
    | 'missing-bin-file'
    | 'missing-bin-shebang'
    | 'bare-double-dash-in-pnpm-run'
    | 'forbidden-npm-run-all'
    | 'forbidden-script-runner'
    | 'script-curl-pipe-shell'
    | 'script-tls-disabled'
    | 'no-inline-node-eval'
  path: string
  message: string
}

export interface PackageScriptsSummary {
  ok: boolean
  checkedScripts: number
  checkedBins: number
  violations: PackageScriptViolation[]
}

const NODE_SCRIPT_RE =
  /\bnode\b(?:\s+(?:--[a-zA-Z0-9_-]+(?:=[^\s"'`]+)?|-[a-zA-Z0-9]+))*\s+([a-zA-Z0-9_./-]+\.(?:mts|mjs|cjs|js))\b/gu
const PNPM_BARE_DASH_RE = /\bpnpm\s+(?:run\s+)?[a-zA-Z0-9:_-]+\s+--(?:\s|$)/u
const NPM_RUN_ALL_RE = /(?:^|[;&|(]\s*)(?:npm-run-all2?|run-p|run-s)\b/u
const FORBIDDEN_RUNNER_RE =
  /(?:^|[;&|(]\s*)(?:(?:npx|tsx|ts-node|corepack)\b|pnpm\s+dlx\b)|\bnode\b[^\n;&|]*--experimental-strip-types\b/u
const SCRIPT_CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/u
const SCRIPT_TLS_DISABLE_RE =
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b|\bcurl\b[^\n;&|]*(?:\s-k(?:\s|$)|\s--insecure\b)/u
const INLINE_NODE_EVAL_RE =
  /(?:^|[\s;&|(])node(?:\s+(?:--[a-zA-Z0-9_-]+(?:=[^\s"'`]+)?|-(?![ep]\b)[a-zA-Z0-9]+))*\s+(?:--eval(?:=|\b)|--print(?:=|\b)|-(?:e|p|pe|ep)\b)/u

function checkScriptPolicy(
  scriptName: string,
  command: string,
): PackageScriptViolation[] {
  const violations: PackageScriptViolation[] = []
  if (command.includes('--') && PNPM_BARE_DASH_RE.test(command)) {
    violations.push({
      script: scriptName,
      rule: 'bare-double-dash-in-pnpm-run',
      path: 'package.json',
      message: `Script "${scriptName}" passes flags after a bare "--" in pnpm run; pass flags directly after the script name.`,
    })
  }
  if (command.includes('run-') && NPM_RUN_ALL_RE.test(command)) {
    violations.push({
      script: scriptName,
      rule: 'forbidden-npm-run-all',
      path: 'package.json',
      message: `Script "${scriptName}" uses removed npm-run-all/run-p/run-s; use pnpm regexp script groups instead.`,
    })
  }
  if (FORBIDDEN_RUNNER_RE.test(command)) {
    violations.push({
      script: scriptName,
      rule: 'forbidden-script-runner',
      path: 'package.json',
      message: `Script "${scriptName}" uses a forbidden runner (npx/pnpm dlx/tsx/ts-node/corepack/--experimental-strip-types).`,
    })
  }
  if (
    (command.includes('curl') || command.includes('wget')) &&
    SCRIPT_CURL_PIPE_RE.test(command)
  ) {
    violations.push({
      script: scriptName,
      rule: 'script-curl-pipe-shell',
      path: 'package.json',
      message: `Script "${scriptName}" pipes curl/wget directly into a shell.`,
    })
  }
  if (
    (command.includes('NODE_TLS_REJECT_UNAUTHORIZED') ||
      command.includes('curl')) &&
    SCRIPT_TLS_DISABLE_RE.test(command)
  ) {
    violations.push({
      script: scriptName,
      rule: 'script-tls-disabled',
      path: 'package.json',
      message: `Script "${scriptName}" disables TLS certificate verification.`,
    })
  }
  if (command.includes('node') && INLINE_NODE_EVAL_RE.test(command)) {
    violations.push({
      script: scriptName,
      rule: 'no-inline-node-eval',
      path: 'package.json',
      message: `Script "${scriptName}" uses inline \`node -e\`/\`--eval\`; extract it into a typed \`.mts\` script under scripts/.`,
    })
  }
  return violations
}

export function extractNodeScriptPaths(command: string): string[] {
  if (!command.includes('node')) {
    return []
  }
  const paths: string[] = []
  for (const match of command.matchAll(NODE_SCRIPT_RE)) {
    const candidate = match[1]
    if (candidate && !candidate.startsWith('-')) {
      paths.push(candidate)
    }
  }
  return paths.length > 1 ? [...new Set(paths)] : paths
}

function checkBinField(
  rootDir: string,
  binField: unknown,
): { checked: number; violations: PackageScriptViolation[] } {
  const entries: Array<[string, string]> = []
  if (typeof binField === 'string') {
    entries.push(['bin', binField])
  } else if (binField && typeof binField === 'object') {
    for (const [name, target] of Object.entries(
      binField as Record<string, unknown>,
    )) {
      if (typeof target === 'string') {
        entries.push([name, target])
      }
    }
  }

  const index = getActiveRepoFileIndex(rootDir)
  const violations: PackageScriptViolation[] = []
  for (const [name, target] of entries) {
    const cleaned = target.replace(/^\.\//u, '')
    const exists =
      index?.fileSet.has(cleaned) || existsSync(path.resolve(rootDir, cleaned))
    if (!exists) {
      if (!cleaned.startsWith('dist/')) {
        violations.push({
          script: `bin.${name}`,
          rule: 'missing-bin-file',
          path: cleaned,
          message: `Bin target "${cleaned}" for "${name}" does not exist on disk.`,
        })
      }
      continue
    }
    if (/\.(?:mts|mjs|cjs|js)$/u.test(cleaned)) {
      const text = readTextCached(rootDir, cleaned)
      const nl = text.indexOf('\n')
      const firstLine = nl === -1 ? text : text.slice(0, nl)
      if (!firstLine.startsWith('#!/usr/bin/env node')) {
        violations.push({
          script: `bin.${name}`,
          rule: 'missing-bin-shebang',
          path: cleaned,
          message: `Bin target "${cleaned}" must start with "#!/usr/bin/env node".`,
        })
      }
    }
  }
  return { checked: entries.length, violations }
}

export function checkPackageScripts(
  rootDir = REPO_ROOT,
): PackageScriptsSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const hasPkg =
    index?.fileSet.has('package.json') ||
    existsSync(path.resolve(rootDir, 'package.json'))
  if (!hasPkg) {
    return { ok: true, checkedScripts: 0, checkedBins: 0, violations: [] }
  }
  const cleanScope = openCleanBlobScope(rootDir, index, 'package-scripts:2')
  if (cleanScope?.isClean('package.json')) {
    return { ok: true, checkedScripts: 0, checkedBins: 0, violations: [] }
  }
  const manifest = readJsonCached(rootDir, 'package.json') as {
    scripts?: Record<string, unknown>
    bin?: unknown
  }
  const violations: PackageScriptViolation[] = []
  let checkedScripts = 0

  if (manifest.scripts && typeof manifest.scripts === 'object') {
    for (const [scriptName, rawCommand] of Object.entries(manifest.scripts)) {
      if (typeof rawCommand !== 'string') {
        continue
      }
      checkedScripts += 1
      violations.push(...checkScriptPolicy(scriptName, rawCommand))
      for (const relScript of extractNodeScriptPaths(rawCommand)) {
        const cleaned = relScript.replace(/^\.\//u, '')
        if (cleaned.startsWith('dist/')) {
          continue
        }
        const exists =
          index?.fileSet.has(cleaned) ||
          existsSync(path.resolve(rootDir, cleaned))
        if (!exists) {
          violations.push({
            script: scriptName,
            rule: 'missing-script-file',
            path: cleaned,
            message: `Script "${scriptName}" invokes missing file "${cleaned}".`,
          })
        }
      }
    }
  }

  const binCheck = checkBinField(rootDir, manifest.bin)
  violations.push(...binCheck.violations)

  if (violations.length === 0) {
    cleanScope?.markClean('package.json')
  }
  cleanScope?.flush()

  return {
    ok: violations.length === 0,
    checkedScripts,
    checkedBins: binCheck.checked,
    violations,
  }
}

export function runCheckPackageScriptsCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkPackageScripts(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Package scripts check passed (${summary.checkedScripts} script(s), ${summary.checkedBins} bin(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.script} (${v.path}): ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Verify package.json node script paths exist on disk and bin targets have node shebangs',
  help: 'Usage: node check-package-scripts.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckPackageScriptsCli, meta)
}
