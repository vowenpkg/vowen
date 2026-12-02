#!/usr/bin/env node
/**
 * @file Pack-then-verify + staged npm publish orchestrator for Vowen's 3-phase
 *   release:
 *
 *   - `--phase=native --native-dir=<dir>`: packs and verifies the 16 staged
 *     `@vowen/guard-*` and `@vowen/scan-*` tarballs, then stages (or dry-runs)
 *     each verified tarball.
 *   - `--phase=workspace`: packs all 17 `@vowen/*` workspace packages in
 *     topological order plus root `@vowen/cli`, runs the isolated
 *     `node_modules/` import + CLI smoke check against the packed tarballs,
 *     then stages (or dry-runs) each verified tarball. Enforces OIDC-only
 *     trusted publishing, `GITHUB_RUN_ATTEMPT === '1'` rerun protection,
 *     ambient npm token rejection, non-reusable version checks, and strict
 *     `pnpm stage publish <tarball> --json` stage-ID validation.
 */

import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../.vowen/scripts/process/script-output.mts'
import {
  packAndVerifyWorkspaceArtifacts,
  packPackageTarball,
  verifyNativeLeafTarball,
} from './check-package-artifact.mts'
import type { PackedTarballRecord } from './check-package-artifact.mts'

export const NPM_REGISTRY_URL = 'https://registry.npmjs.org'
export const ALLOWED_PUBLISH_REPO = 'vowenpkg/vowen'
export const ALLOWED_PUBLISH_REF = 'refs/heads/main'
export const FORBIDDEN_NPM_TOKEN_VARS = [
  'NODE_AUTH_TOKEN',
  'NPM_AUTH_TOKEN',
  'NPM_TOKEN',
] as const

const STAGE_UUID_RE =
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu
const OIDC_FAILURE_RE = /ERR_PNPM_AUTH_TOKEN_EXCHANGE|Skipped OIDC/u
const FULL_SHA_RE = /^[a-f\d]{40}$/u
const DIST_TAG_RE = /^[a-z0-9][a-z0-9._-]*$/iu

export interface StagedPublishResult {
  readonly name: string
  readonly version: string
  readonly tag: string
  readonly dryRun: boolean
  readonly stageId?: string | undefined
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => { readonly stdout: string; readonly stderr: string }

export function parseNpmStageId(
  output: string,
  name: string,
  version: string,
): string {
  let value: unknown
  try {
    value = JSON.parse(output) as unknown
  } catch {
    throw new Error('pnpm stage publish --json returned invalid JSON.')
  }
  const summary = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value as Record<string, unknown>)
      : []
  const matches = summary.filter(
    item =>
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>)['name'] === name &&
      (item as Record<string, unknown>)['version'] === version,
  )
  const item = matches[0] as Record<string, unknown> | undefined
  const id = item?.['stageId']
  if (
    matches.length !== 1 ||
    typeof id !== 'string' ||
    !STAGE_UUID_RE.test(id)
  ) {
    throw new Error(`Expected one npm stage identity for ${name}@${version}.`)
  }
  return id
}

function validateCiPublishContext(env: NodeJS.ProcessEnv): void {
  if (env['GITHUB_ACTIONS'] !== 'true' || !env['GITHUB_RUN_ID']) {
    throw new Error(
      'Staging is available only inside the npm publish workflow.',
    )
  }
  if (env['GITHUB_RUN_ATTEMPT'] !== '1') {
    throw new Error(
      'Recover the original npm stage; workflow reruns cannot upload a version again.',
    )
  }
  if (
    env['GITHUB_REPOSITORY'] !== ALLOWED_PUBLISH_REPO ||
    env['GITHUB_REF'] !== ALLOWED_PUBLISH_REF
  ) {
    throw new Error(
      `Refusing non-dry-run publish from ${env['GITHUB_REPOSITORY'] ?? '(unknown)'} (${env['GITHUB_REF'] ?? '(unknown)'}). Publish from ${ALLOWED_PUBLISH_REPO} ${ALLOWED_PUBLISH_REF}.`,
    )
  }
  if (
    !env['ACTIONS_ID_TOKEN_REQUEST_URL'] ||
    !env['ACTIONS_ID_TOKEN_REQUEST_TOKEN']
  ) {
    throw new Error('The publish job requires an OIDC token.')
  }
  if (!env['GITHUB_SHA'] || !FULL_SHA_RE.test(env['GITHUB_SHA'])) {
    throw new Error('The publish job must identify its source commit.')
  }
}

export function validatePublishEnv(
  env: NodeJS.ProcessEnv,
  options: { readonly dryRun: boolean; readonly distTag: string },
): void {
  if (!DIST_TAG_RE.test(options.distTag)) {
    throw new Error(`Invalid npm dist-tag "${options.distTag}".`)
  }
  for (const key of FORBIDDEN_NPM_TOKEN_VARS) {
    if (env[key]) {
      throw new Error(
        `${key} is set; OIDC publishing forbids long-lived npm tokens.`,
      )
    }
  }
  if (!options.dryRun) {
    validateCiPublishContext(env)
  }
}

export function buildStagePublishArgs(
  tarball: string,
  distTag: string,
): string[] {
  return [
    'stage',
    'publish',
    tarball,
    '--access',
    'public',
    '--tag',
    distTag,
    '--no-git-checks',
    '--ignore-scripts',
    '--provenance',
    `--registry=${NPM_REGISTRY_URL}`,
    '--json',
  ]
}

export function buildDryRunPublishArgs(
  tarball: string,
  distTag: string,
): string[] {
  return [
    'publish',
    tarball,
    '--access',
    'public',
    '--tag',
    distTag,
    '--no-git-checks',
    '--ignore-scripts',
    `--registry=${NPM_REGISTRY_URL}`,
    '--dry-run',
  ]
}

export function sanitizeDryRunEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  delete next['ACTIONS_ID_TOKEN_REQUEST_TOKEN']
  delete next['ACTIONS_ID_TOKEN_REQUEST_URL']
  delete next['NPM_CONFIG_PROVENANCE']
  delete next['GITHUB_ACTIONS']
  return next
}

export async function assertVersionNotPublished(
  name: string,
  version: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(
    `${NPM_REGISTRY_URL}/${encodeURIComponent(name)}`,
    {
      signal: AbortSignal.timeout(30_000),
      headers: { 'cache-control': 'no-cache' },
    },
  )
  if (response.status === 200) {
    const data = (await response.json()) as {
      versions?: Record<string, unknown>
    }
    if (Object.hasOwn(data.versions ?? {}, version)) {
      throw new Error(
        `${name}@${version} is already public; versions are never reused.`,
      )
    }
    return
  }
  if (response.status !== 404) {
    throw new Error(
      `npm registry lookup failed for ${name} with HTTP ${response.status}.`,
    )
  }
}

export function defaultRunCommand(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): { readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(command, [...args], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
    shell: process.platform === 'win32' && command === 'pnpm',
  })
  const stdout = result.stdout ?? ''
  const stderr = result.stderr ?? ''
  if (stdout) {
    process.stdout.write(stdout)
  }
  if (stderr) {
    process.stderr.write(stderr)
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed with status ${result.status}.`,
    )
  }
  return { stdout, stderr }
}

export async function publishTarballs(
  records: readonly PackedTarballRecord[],
  options: {
    readonly dryRun: boolean
    readonly distTag: string
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly runner?: CommandRunner | undefined
  },
): Promise<StagedPublishResult[]> {
  const env = options.env ?? process.env
  const runner = options.runner ?? defaultRunCommand
  validatePublishEnv(env, { dryRun: options.dryRun, distTag: options.distTag })

  const results: StagedPublishResult[] = []
  try {
    for (const record of records) {
      if (options.dryRun) {
        runner(
          'pnpm',
          buildDryRunPublishArgs(record.tarballPath, options.distTag),
          sanitizeDryRunEnv(env),
        )
        results.push({
          name: record.name,
          version: record.version,
          tag: options.distTag,
          dryRun: true,
        })
        continue
      }

      await assertVersionNotPublished(
        record.name,
        record.version,
        options.fetchImpl,
      )
      const { stdout, stderr } = runner(
        'pnpm',
        buildStagePublishArgs(record.tarballPath, options.distTag),
        env,
      )
      if (OIDC_FAILURE_RE.test(stdout) || OIDC_FAILURE_RE.test(stderr)) {
        throw new Error(
          `npm OIDC token exchange failed for ${record.name}@${record.version}; check trusted publisher configuration.`,
        )
      }
      const stageId = parseNpmStageId(stdout, record.name, record.version)
      process.stdout.write(
        `Stage ready: ${record.name}@${record.version}, tag ${options.distTag}, ID ${stageId}\n`,
      )
      results.push({
        name: record.name,
        version: record.version,
        tag: options.distTag,
        dryRun: false,
        stageId,
      })
    }
  } finally {
    const summaryPath = env['GITHUB_STEP_SUMMARY']
    if (!options.dryRun && summaryPath && results.length > 0) {
      const rows = results
        .map(
          r =>
            `| \`${r.name}\` | \`${r.version}\` | \`${r.tag}\` | \`${r.stageId}\` |`,
        )
        .join('\n')
      appendFileSync(
        summaryPath,
        `\n## npm staged packages\n\n| Package | Version | Dist-tag | Stage ID |\n| --- | --- | --- | --- |\n${rows}\n`,
      )
    }
  }

  return results
}

export async function main(): Promise<number> {
  const logger = getScriptLogger()
  const args = getScriptArgs()
  const phase = args.find(a => a.startsWith('--phase='))?.slice(8)
  const nativeDirArg = args.find(a => a.startsWith('--native-dir='))?.slice(13)
  const distTag =
    args.find(a => a.startsWith('--tag='))?.slice(6) ??
    process.env['DIST_TAG'] ??
    'latest'
  const dryRun = args.includes('--dry-run') || process.env['DRY_RUN'] === 'true'

  if (phase !== 'native' && phase !== 'workspace') {
    throw new Error(
      'Expected --phase=native or --phase=workspace. Usage: node scripts/publish/publish.mts --phase=<native|workspace> [--native-dir=<dir>] [--tag=<tag>] [--dry-run]',
    )
  }

  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-publish-tarballs-'))
  try {
    let records: readonly PackedTarballRecord[]
    if (phase === 'native') {
      const nativeDir = path.resolve(
        REPO_ROOT,
        nativeDirArg ?? '.cache/vowen/npm-native-packages',
      )
      const pkgDirs = readdirSync(nativeDir)
        .toSorted()
        .map(entry => path.join(nativeDir, entry))
        .filter(dir => existsSync(path.join(dir, 'package.json')))
      if (pkgDirs.length !== 16) {
        throw new Error(
          `Expected 16 staged native packages in ${nativeDir}, found ${pkgDirs.length}.`,
        )
      }
      records = pkgDirs.map(dir => {
        const record = packPackageTarball(dir, tempDir)
        verifyNativeLeafTarball(record)
        return record
      })
    } else {
      const verified = packAndVerifyWorkspaceArtifacts({
        repoRoot: REPO_ROOT,
        keepTarballsDir: tempDir,
      })
      records = verified.records
      logger.info(
        `[publish] verified ${records.length} workspace tarball(s), ${verified.checkedImports} ESM+CJS exports, and ${verified.checkedBins} CLI bins before upload`,
      )
    }

    const results = await publishTarballs(records, {
      dryRun,
      distTag,
      env: process.env,
    })
    logger.info(
      `[publish] ${dryRun ? 'dry-run verified' : 'staged'} ${results.length} package(s) under dist-tag "${distTag}"`,
    )
    return 0
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Pack, verify, and stage-publish Vowen npm packages (native leaves or workspace packages + @vowen/cli) with OIDC provenance',
  help: 'Usage: node scripts/publish/publish.mts --phase=<native|workspace> [--native-dir=<dir>] [--tag=<tag>] [--dry-run]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
