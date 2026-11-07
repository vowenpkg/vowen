/**
 * @file GitHub-API detection helpers backing `lint-github-settings.mts`'s
 *   audit: repo config loading, `gh api` wrapper, and the app / workflow
 *   presence probes. Split out to keep each file in the split under the
 *   500-line soft cap.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { gitSync } from '../git/exec.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../paths.mts'
import { REQUIRED_APP_SLUGS, SHARED_WORKFLOW_BASENAMES } from './types.mts'
import type {
  CheckSuitesPayload,
  CustomPropertyValue,
  WorkflowsPayload,
} from './types.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

// Inline path + config-loader equivalents of the keel template's
// paths.mts helpers. `lint-github-settings.mts` cascades into keel
// repos whose per-package `paths.mts` is intentionally minimal
// (`keel-cli`, `ultrathink`, etc. only export REPO_ROOT +
// package-specific build paths). Importing `NODE_MODULES_CACHE_DIR` /
// `loadKeelConfig` from `./paths.mts` would force every
// consumer to widen their paths.mts surface — wrong direction. Keep
// the per-package paths.mts narrow; carry the standalone helpers here.
const KEEL_CONFIG_PRIMARY_REL =
  '.config/repo/keel.json'
const KEEL_CONFIG_LEGACY_REL = '.vowen.json'

interface LoadedKeelConfig {
  readonly value: Record<string, unknown>
}

function loadKeelConfig(
  repoRoot: string,
): LoadedKeelConfig | undefined {
  const primary = path.join(repoRoot, KEEL_CONFIG_PRIMARY_REL)
  const legacy = path.join(repoRoot, KEEL_CONFIG_LEGACY_REL)
  const target = existsSync(primary)
    ? primary
    : existsSync(legacy)
      ? legacy
      : undefined
  if (!target) {
    return undefined
  }
  let raw: string
  try {
    raw = readFileSync(target, 'utf8')
  } catch {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  return { value: parsed as Record<string, unknown> }
}

/**
 * Resolve `<owner>/<repo>` by parsing the `origin` git remote. We deliberately
 * use `origin` instead of `gh repo view` because in a fork checkout (e.g.
 * keel-packageurl-js, a fork of package-url/packageurl-js), `gh repo view`
 * returns the UPSTREAM parent, not the example-org fork. The audit needs to
 * inspect the example-org fork's settings, not upstream's. The git remote is the
 * source of truth for "which repo does this checkout push to."
 */
export function resolveRepo(): string | undefined {
  const remote = gitSync(['config', '--get', 'remote.origin.url'], {
    cwd: REPO_ROOT,
  })
  if (remote.status !== 0) {
    return undefined
  }
  const url = String(remote.stdout).trim()
  // Match `git@github.com:owner/repo[.git]` or
  // `https://github.com/owner/repo[.git]`.
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url)
  if (!m) {
    return undefined
  }
  return `${m[1]}/${m[2]}`
}

/**
 * Thin wrapper around `gh api`. Returns JSON-parsed body on success or
 * undefined on any error. The caller decides whether undefined is an
 * audit-failing condition or a soft skip.
 */
/**
 * A `gh` runner, injected so the API-shaped detectors below are testable
 * without the network. Mirrors the subset of `spawnSync`'s result these
 * functions read. Same injected-runner convention as `GitExec` in
 * `../backup/branches/prune.mts` — one way to make a shelling-out keel script
 * testable, not one per script.
 */
export type GhSpawn = (args: string[]) => {
  status: number | null
  stdout: string
  stderr?: string | undefined
}

/**
 * The production runner: `gh` via spawnSync, rooted at the repo.
 */
export function ghSpawn(args: string[]): ReturnType<GhSpawn> {
  const r = spawnSync('gh', args, { cwd: REPO_ROOT })
  return {
    status: r.status,
    stderr: String(r.stderr ?? ''),
    stdout: String(r.stdout ?? ''),
  }
}

/**
 * The `-F`/`-f` field arguments for a `gh api` request body. `gh api` takes
 * raw JSON values (bool, number, null, array, object) with `-F` and strings
 * with `-f`, so each entry contributes a flag and a `key=value` pair.
 */
export function ghBodyFieldFlags(body: Record<string, unknown>): string[] {
  const args: string[] = []
  for (const [k, v] of Object.entries(body)) {
    const isRaw =
      typeof v === 'boolean' ||
      typeof v === 'number' ||
      v === null ||
      Array.isArray(v) ||
      typeof v === 'object'
    const flag = isRaw ? '-F' : '-f'
    args.push(flag, `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
  }
  return args
}

export interface GhApiOptions {
  body?: Record<string, unknown> | undefined
  method?: 'GET' | 'PATCH' | undefined
  runGh?: GhSpawn | undefined
}

export function ghApi<T>(
  endpoint: string,
  options?: GhApiOptions | undefined,
): T | undefined {
  const {
    body,
    method = 'GET',
    runGh = ghSpawn,
  } = { __proto__: null, ...options } as GhApiOptions
  const args = ['api', endpoint]
  if (method !== 'GET') {
    args.push('-X', method)
  }
  if (body) {
    args.push(...ghBodyFieldFlags(body))
  }
  const r = runGh(args)
  if (r.status !== 0) {
    if (getEnvValue('DEBUG')) {
      process.stderr.write(`gh ${args.join(' ')} failed: ${r.stderr ?? ''}\n`)
    }
    return undefined
  }
  if (!String(r.stdout).trim()) {
    return undefined as unknown as T
  }
  try {
    return JSON.parse(String(r.stdout)) as T
  } catch {
    return undefined
  }
}

/**
 * Load the repo's custom-property values. Returns `{ <name>: <value or null>
 * }`. Empty object when the API isn't available or the call fails — equivalent
 * to "no opt-outs."
 */
export function loadCustomProperties(
  repo: string,
  runGh: GhSpawn = ghSpawn,
): Record<string, string | null> {
  const props = ghApi<CustomPropertyValue[]>(
    `repos/${repo}/properties/values`,
    { runGh },
  )
  if (!Array.isArray(props)) {
    return {}
  }
  const out: Record<string, string | null> = {}
  for (let i = 0, { length } = props; i < length; i += 1) {
    const p = props[i]!
    if (typeof p.property_name === 'string') {
      if (p.value === null || typeof p.value === 'string') {
        out[p.property_name] = p.value
      }
    }
  }
  return out
}

/**
 * Read the declared GitHub apps from this checkout's
 * `.config/repo/keel.json` (the keel-config canon — sibling of
 * `claude`, `workspace`, `hooks` blocks). Schema:
 *
 * { "github": { "apps": ["cursor", "keel-security", "keel-trufflehog"] } }
 *
 * Used for apps whose installation can't be reliably inferred from check-suites
 * — keel-trufflehog being the canonical example (it only posts a check-suite
 * when a secret is found, so a clean repo with the app installed would
 * false-negative under check-suites detection alone).
 *
 * Audit treats apps listed here as installed, trust the manifest. The
 * maintainer's signed statement IS the install record — trust +
 * verify-once-via-eyeballs > unreliable automation.
 */
export function readDeclaredApps(): Set<string> {
  const declared = new Set<string>()
  const loaded = loadKeelConfig(REPO_ROOT)
  if (!loaded) {
    return declared
  }
  const github = loaded.value['github']
  if (typeof github !== 'object' || github === null) {
    return declared
  }
  const apps = (github as Record<string, unknown>)['apps']
  if (Array.isArray(apps)) {
    for (let i = 0, { length } = apps; i < length; i += 1) {
      const a = apps[i]!
      if (typeof a === 'string') {
        declared.add(a)
      }
    }
  }
  return declared
}

/**
 * Probe app presence by listing check-SUITES, not check-runs, on recent
 * commits. Why suites and not runs: - Check-runs are only created when an app
 * posts a finding. Apps like keel-trufflehog that only report on
 * secrets-found don't post check-runs on clean commits — listing check-runs
 * would false-negative. - Check-suites are created whenever an app receives the
 * commit webhook, regardless of whether it ultimately posted a run. This is the
 * broader signal — "did this app see the event."
 *
 * Walks the most recent 10 commits on the repo's default branch (resolved at
 * call time so forks with `main` work the same as `master`-only legacy repos).
 * Returns the union of app slugs observed.
 */
export function detectInstalledApps(
  repo: string,
  defaultBranch: string,
  runGh: GhSpawn = ghSpawn,
): Set<string> {
  const seen = new Set<string>()
  // List of commits, not a single commit — `/commits` (plural) with
  // `sha` query for the branch ref. The singular `/commits/{ref}`
  // endpoint returns ONE commit, which is the bug shape this fixes.
  const commits = ghApi<Array<{ sha?: string | undefined }>>(
    `repos/${repo}/commits?sha=${encodeURIComponent(defaultBranch)}&per_page=10`,
    { runGh },
  )
  for (const c of commits ?? []) {
    if (!c.sha) {
      continue
    }
    const suites = ghApi<CheckSuitesPayload>(
      `repos/${repo}/commits/${c.sha}/check-suites?per_page=100`,
      { runGh },
    )
    for (const s of suites?.check_suites ?? []) {
      if (s.app?.slug) {
        seen.add(s.app.slug)
      }
    }
    if (seen.size >= REQUIRED_APP_SLUGS.length) {
      break
    }
  }
  return seen
}

export function detectLocalShadows(
  repo: string,
  runGh: GhSpawn = ghSpawn,
): Array<{ basename: string; localPath: string }> {
  const out: Array<{ basename: string; localPath: string }> = []
  const wf = ghApi<WorkflowsPayload>(
    `repos/${repo}/actions/workflows?per_page=100`,
    { runGh },
  )
  if (!wf?.workflows) {
    return out
  }
  for (const w of wf.workflows) {
    if (!w.path || !w.path.startsWith('.github/workflows/')) {
      continue
    }
    const basename = w.path.slice('.github/workflows/'.length)
    if (basename.startsWith('_local-not-for-reuse-')) {
      continue
    }
    if (
      !SHARED_WORKFLOW_BASENAMES.includes(
        basename as (typeof SHARED_WORKFLOW_BASENAMES)[number],
      )
    ) {
      continue
    }
    const r = runGh(['api', `repos/${repo}/contents/${w.path}`])
    if (r.status !== 0) {
      continue
    }
    let bodyRaw: string
    try {
      const obj = JSON.parse(String(r.stdout)) as {
        content?: string | undefined
        encoding?: string | undefined
      }
      if (obj.encoding !== 'base64' || !obj.content) {
        continue
      }
      bodyRaw = Buffer.from(obj.content, 'base64').toString('utf8')
    } catch {
      continue
    }
    // Exemption 1: delegates to the shared workflow via `uses:`.
    if (
      /uses:\s*example-org\/keel-registry\/\.github\/workflows\//.test(bodyRaw)
    ) {
      continue
    }
    // Exemption 2: explicit opt-out comment. Single unified keel
    // marker `socket-bypass: <name>` (one prefix for hooks, custom
    // lints, audits — fewer prefixes to remember).
    //   # socket-bypass: workflow-shadow -- <reason>
    // Free-text reason after `--` is encouraged but not parsed;
    // maintainer accountability via git blame.
    if (/^#\s*socket-bypass:\s*workflow-shadow\b/m.test(bodyRaw)) {
      continue
    }
    out.push({ basename, localPath: w.path })
  }
  return out
}
