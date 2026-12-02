#!/usr/bin/env node
/**
 * @file Multi-ecosystem npm + Cargo workspace release bump CLI backed by
 *   `executeMixedWorkspaceBump` (span editing, transactional rollback,
 *   same-commit lockfiles, mixed workspace graph + range rewriting, strict
 *   manifest-vs-tag anchor validation, and prerelease propagation).
 */

import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { runCapture } from '../../registry/shared.mts'

import { DIRTY_TREE_POLICIES } from './dirty-tree.mts'
import { executeMixedWorkspaceBump } from './mixed-workspace-bump.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import type { MixedWorkspaceBumpOptions } from './mixed-workspace-bump.mts'

const logger = getScriptLogger()

export const WORKSPACE_BUMP_USAGE = `Usage: node .vowen/scripts/release/bump/run-workspace.mts <bump|version> [options]

  Plans and executes a transactional release bump across npm (package.json)
  and Cargo (Cargo.toml) workspaces with strict manifest-vs-tag anchor
  validation, internal range rewriting, prerelease propagation, and
  same-commit lockfile refresh.

  Arguments:
    <bump|version>      patch, minor, major, prepatch, preminor, premajor,
                        prerelease, or an explicit X.Y.Z semver version

  Options:
    --independent       Release workspace units independently
    --target <name>     Target unit or package name (repeatable; requires --independent)
    --all               Bump all workspace units even when unchanged
    --adopt             Adopt units past 0.0.0 whose expected tag does not exist yet
    --preid <id>        Prerelease identifier (for example: next, rc, beta)
    --tag <template>    Tag template (default: v{version} or {name}@{version})
    --message <tpl>     Commit message template
    --root <dir>        Workspace root directory (relative to repo top or absolute; default: repo root)
    --dry-run           Preview the structured release plan without writing files
    --no-tags           Skip creating annotated git tags on the bump commit`

export interface ParsedWorkspaceBumpArgs {
  readonly adopt: boolean
  readonly all: boolean
  readonly createTags: boolean
  readonly dryRun: boolean
  readonly independent: boolean
  readonly input: string
  readonly messageTemplate: string | undefined
  readonly preid: string | undefined
  readonly root: string
  readonly tagTemplate: string | undefined
  readonly targets: readonly string[]
}

export function parseWorkspaceBumpArgs(
  argv: readonly string[],
  top: string = REPO_ROOT,
): ParsedWorkspaceBumpArgs {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      adopt: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      independent: { type: 'boolean', default: false },
      message: { type: 'string' },
      'no-tags': { type: 'boolean', default: false },
      preid: { type: 'string' },
      root: { type: 'string' },
      tag: { type: 'string' },
      target: { type: 'string', multiple: true },
    },
    strict: true,
  })
  const input = positionals[0]
  if (!input || positionals.length > 1) {
    throw new Error(
      'Expected exactly one bump target (patch, minor, major, prepatch, preminor, premajor, prerelease, or X.Y.Z).',
    )
  }
  return {
    adopt: values.adopt,
    all: values.all,
    createTags: !values['no-tags'],
    dryRun: values['dry-run'],
    independent: values.independent,
    input,
    messageTemplate: values.message,
    preid: values.preid,
    root: values.root ? path.resolve(top, values.root) : top,
    tagTemplate: values.tag,
    targets: values.target ?? [],
  }
}

async function resolveWorkspaceRepoTop(
  root: string,
  fallbackTop: string,
): Promise<{ readonly root: string; readonly top: string }> {
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Workspace root directory does not exist: "${root}"`)
  }
  const canonicalRoot = realpathSync(root)
  const canonicalFallback = existsSync(fallbackTop)
    ? realpathSync(fallbackTop)
    : fallbackTop
  const toplevel = await runCapture(
    'git',
    ['rev-parse', '--show-toplevel'],
    canonicalRoot,
  )
  if (toplevel.code === 0 && toplevel.stdout.trim()) {
    const gitTop = toplevel.stdout.trim()
    return {
      root: canonicalRoot,
      top: existsSync(gitTop) ? realpathSync(gitTop) : gitTop,
    }
  }
  return { root: canonicalRoot, top: canonicalFallback }
}

export async function main(
  argv: readonly string[] = getScriptArgs(),
  top: string = REPO_ROOT,
): Promise<ScriptResult | undefined> {
  let parsed: ParsedWorkspaceBumpArgs
  try {
    parsed = parseWorkspaceBumpArgs(argv, top)
  } catch (error) {
    logger.fail(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    return undefined
  }

  let resolvedPaths: { readonly root: string; readonly top: string }
  try {
    resolvedPaths = await resolveWorkspaceRepoTop(parsed.root, top)
  } catch (error) {
    logger.fail(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    return undefined
  }

  const options: MixedWorkspaceBumpOptions = {
    adopt: parsed.adopt,
    all: parsed.all,
    createTags: parsed.createTags,
    dirtyTreePolicy: DIRTY_TREE_POLICIES.CLEAN_REQUIRED,
    dryRun: parsed.dryRun,
    independent: parsed.independent,
    input: parsed.input,
    messageTemplate: parsed.messageTemplate,
    preid: parsed.preid,
    root: resolvedPaths.root,
    tagTemplate: parsed.tagTemplate,
    targets: parsed.targets,
    top: resolvedPaths.top,
    warn: message => logger.warn(message),
  }

  try {
    const result = await executeMixedWorkspaceBump(options)
    if (result.units.length === 0) {
      logger.info('No workspace units need a release.')
    } else if (result.dryRun) {
      logger.info(
        `Dry-run planned ${result.units.length} workspace release unit(s): ${result.units.map(unit => unit.tag).join(', ')}.`,
      )
    } else {
      logger.info(
        `Released ${result.units.length} workspace unit(s): ${result.units.map(unit => unit.tag).join(', ')}.`,
      )
    }
    return { exitCode: 0, data: result }
  } catch (error) {
    logger.fail(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    return undefined
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'plan and execute transactional release bumps across mixed npm and Cargo workspaces',
  help: WORKSPACE_BUMP_USAGE,
  intents: [
    'bump mixed workspace versions',
    'plan multi-ecosystem npm and cargo release',
  ],
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
