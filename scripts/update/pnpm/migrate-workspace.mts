#!/usr/bin/env node
/**
 * @file Deterministic cross-repo CLI to migrate `pnpm-workspace.yaml` to
 *   pnpm 13-aligned settings (`permissions:`, `virtualStoreType:`,
 *   `autoDedupe`, `failIfNoMatch`, `lockfile.includeResolutionSettings`)
 *   across Vowen and all local Vowen-adopted sibling repositories in one pass.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'
import {
  checkPnpmWorkspaceText,
  checkPnpmWorkspaceWarnings,
} from '../../../packages/check/codify/check-pnpm-workspace.mts'
import { migratePnpmWorkspaceText } from '../../../packages/check/codify/pnpm-workspace-migrate.mts'
import { discoverAdoptedRepos } from '../../vowen/adopted.mts'
import {
  bumpPackageJsonPnpmFloor,
  detectStaleWorkflowPnpmPins,
  detectUnpublishedWorkspaceOptionalDeps,
  injectOptionalDepOverrides,
  workspaceRequiresMinPnpm1230,
} from './migrate-workspace-helpers.mts'
import type { StaleWorkflowPin } from './migrate-workspace-helpers.mts'

export type { StaleWorkflowPin }

export interface RepoMigrationEntry {
  readonly repo: string
  readonly dir: string
  readonly present: boolean
  readonly changed: boolean
  readonly applied: boolean
  readonly changes: readonly string[]
  readonly packageManagerChanged: boolean
  readonly staleWorkflowPins: readonly StaleWorkflowPin[]
  readonly unpublishedOptionalDeps: readonly string[]
  readonly remainingWarnings: number
  readonly violations: number
}

export interface MigrateWorkspacesSummary {
  readonly ok: boolean
  readonly mode: 'check' | 'apply'
  readonly repos: readonly RepoMigrationEntry[]
  readonly changedCount: number
}

function readFlag(args: readonly string[], flag: string): string | undefined {
  for (let i = 0, { length } = args; i < length; i += 1) {
    const arg = args[i]!
    if (arg === flag && i + 1 < length) {
      return args[i + 1]
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1)
    }
  }
  return undefined
}

function migrateSingleTarget(
  target: { readonly name: string; readonly dir: string },
  options: {
    readonly apply: boolean
    readonly injectDefaults?: boolean | undefined
  },
): RepoMigrationEntry {
  const wsPath = path.join(target.dir, 'pnpm-workspace.yaml')
  if (!existsSync(wsPath)) {
    return {
      repo: target.name,
      dir: target.dir,
      present: false,
      changed: false,
      applied: false,
      changes: [],
      packageManagerChanged: false,
      staleWorkflowPins: [],
      unpublishedOptionalDeps: [],
      remainingWarnings: 0,
      violations: 0,
    }
  }

  const rawWs = readFileSync(wsPath, 'utf8')
  const baseRes = migratePnpmWorkspaceText(rawWs, {
    injectDefaults: options.injectDefaults,
  })
  const changes: string[] = [...baseRes.changes]
  let nextWs = baseRes.updated

  const unpublishedOptionalDeps = detectUnpublishedWorkspaceOptionalDeps(
    target.dir,
    nextWs,
  )
  const optRes = injectOptionalDepOverrides(nextWs, unpublishedOptionalDeps)
  if (optRes.added.length > 0) {
    nextWs = optRes.updated
    changes.push(...optRes.added.map(dep => `inject:override:${dep}:optional`))
  }

  const wsChanged = nextWs !== rawWs
  if (wsChanged && options.apply) {
    writeFileSync(wsPath, nextWs, 'utf8')
  }

  const requires1230 = workspaceRequiresMinPnpm1230(nextWs)
  const pmRes = requires1230
    ? bumpPackageJsonPnpmFloor(target.dir, { apply: options.apply })
    : { changed: false, changes: [] }
  if (pmRes.changed) {
    changes.push(...pmRes.changes)
  }
  const staleWorkflowPins = requires1230
    ? detectStaleWorkflowPnpmPins(target.dir)
    : []

  const changed = wsChanged || pmRes.changed
  return {
    repo: target.name,
    dir: target.dir,
    present: true,
    changed,
    applied: options.apply && changed,
    changes,
    packageManagerChanged: pmRes.changed,
    staleWorkflowPins,
    unpublishedOptionalDeps,
    remainingWarnings: checkPnpmWorkspaceWarnings(nextWs).length,
    violations: checkPnpmWorkspaceText(nextWs).length,
  }
}

export function migrateWorkspaces(options?: {
  readonly rootDir?: string | undefined
  readonly baseDir?: string | undefined
  readonly adopted?: boolean | undefined
  readonly apply?: boolean | undefined
  readonly injectDefaults?: boolean | undefined
}): MigrateWorkspacesSummary {
  const rootDir = path.resolve(options?.rootDir ?? REPO_ROOT)
  const apply = options?.apply === true
  const targets: Array<{ readonly name: string; readonly dir: string }> = [
    { name: path.basename(rootDir), dir: rootDir },
  ]
  if (options?.adopted) {
    const siblings = discoverAdoptedRepos({
      baseDir: options.baseDir ?? path.dirname(rootDir),
      excludeDir: rootDir,
    })
    for (const repo of siblings) {
      targets.push({ name: repo.name, dir: repo.dir })
    }
  }

  const repos = targets.map(target =>
    migrateSingleTarget(target, {
      apply,
      injectDefaults: options?.injectDefaults,
    }),
  )

  return {
    ok: repos.every(entry => entry.violations === 0),
    mode: apply ? 'apply' : 'check',
    repos,
    changedCount: repos.filter(entry => entry.changed).length,
  }
}

export function runMigrateWorkspacesCli(
  args: readonly string[] = process.argv.slice(2),
  rootDir = REPO_ROOT,
): number {
  const apply = args.includes('--apply')
  const check = args.includes('--check')
  const jsonMode = args.includes('--json')
  if (apply && check) {
    const message = 'Cannot pass both --check and --apply.'
    if (jsonMode) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2))
    } else {
      console.error(message)
    }
    return 1
  }
  const summary = migrateWorkspaces({
    rootDir,
    baseDir: readFlag(args, '--base-dir'),
    adopted: args.includes('--adopted'),
    apply,
    injectDefaults: !args.includes('--no-defaults'),
  })
  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const verb = apply ? 'Migrated' : 'Would migrate'
    for (const entry of summary.repos) {
      if (!entry.present) {
        continue
      }
      if (entry.changed) {
        console.log(
          `${verb} ${entry.repo}: ${entry.changes.join(', ')} (violations=${entry.violations}, warnings=${entry.remainingWarnings})`,
        )
      } else {
        console.log(
          `Clean ${entry.repo} (violations=${entry.violations}, warnings=${entry.remainingWarnings})`,
        )
      }
      for (const pin of entry.staleWorkflowPins) {
        console.warn(
          `WARN ${entry.repo} stale workflow pnpm pin (<12.30.1): ${pin.file}:${pin.line} (${pin.match})`,
        )
      }
    }
  }
  return summary.ok ? 0 : 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Migrate pnpm-workspace.yaml to pnpm 13-aligned settings across Vowen and all local Vowen-adopted sibling repos',
  help: 'Usage: node scripts/update/pnpm/migrate-workspace.mts [--adopted] [--check|--apply] [--base-dir <dir>] [--no-defaults] [--json]',
  json: 'native',
  intents: [
    'migrate pnpm workspace config across adopted repos',
    'rewrite allowBuilds to permissions across adopted repos',
    'align pnpm 12 workspace config with pnpm 13 defaults',
  ],
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(() => runMigrateWorkspacesCli(process.argv.slice(2)), SCRIPT_META)
}
