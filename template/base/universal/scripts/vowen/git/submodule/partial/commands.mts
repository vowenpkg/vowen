/**
 * @file The four git-partial-submodule subcommand implementations (add / clone
 *   / save-sparse / restore-sparse). Split out of `git/submodule/partial.mts`
 *   so the argparse CLI stays separate from the command bodies; both import the
 *   shared helpers from -internal.mts (no cycle: internal ← commands ← cli).
 *   Ported from Reedbeta/git-partial-submodule (Apache-2.0).
 */

import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  applySparsePatterns,
  getRoots,
  logger,
  readGitmodules,
  readGitOutput,
  runGit,
  toWorktreeRelative,
} from './internal.mts'
import type {
  AddOpts,
  CloneOpts,
  SaveOrRestoreOpts,
  Submodule,
} from './internal.mts'

// The `git clone --filter=blob:none --no-checkout --separate-git-dir …` argv
// for `cmdAdd`'s initial partial clone into the submodule's private repo dir.
export function buildAddCloneArgs(
  config: Pick<AddOpts, 'branch' | 'repository' | 'sparse'>,
  submoduleRepoRoot: string,
  submoduleWorktreeRoot: string,
): string[] {
  const cfg = { __proto__: null, ...config } as typeof config
  return [
    'clone',
    '--filter=blob:none',
    '--no-checkout',
    '--separate-git-dir',
    submoduleRepoRoot,
    ...(cfg.branch ? ['--branch', cfg.branch] : []),
    ...(cfg.sparse ? ['--sparse'] : []),
    cfg.repository,
    submoduleWorktreeRoot,
  ]
}

// The `git clone` argv for `cmdClone`'s per-submodule partial clone; sparse
// patterns, if any, are applied afterward via applySparsePatterns.
//
// `shallow = true` in .gitmodules adds --depth=1 --single-branch. A pinned
// upstream is read by ref, never walked, so its history is weight: perry
// declared shallow and still cloned 5195 commits because this builder never
// read the field. Both flags are spelled, per the keel clone contract.
export function buildSubmoduleCloneArgs(
  submodule: Pick<Submodule, 'branch' | 'shallow'>,
  url: string,
  submoduleRepoRoot: string,
  submoduleWorktreeRoot: string,
): string[] {
  return [
    'clone',
    '--filter=blob:none',
    '--no-checkout',
    '--separate-git-dir',
    submoduleRepoRoot,
    ...(submodule.branch ? ['--branch', submodule.branch] : []),
    ...(isShallowDeclared(submodule.shallow)
      ? ['--depth=1', '--single-branch']
      : []),
    url,
    submoduleWorktreeRoot,
  ]
}

/**
 * Whether a .gitmodules `shallow` value asks for a depth-1 clone. Values arrive
 * as raw strings, so `false` and `0` must not read as truthy.
 */
export function isShallowDeclared(value: string | undefined): boolean {
  if (value === undefined) {
    return false
  }
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes'
}

// `git -C <dir> checkout [<branch>]` argv, shared by cmdAdd's post-clone step.
export function buildCheckoutArgs(
  submoduleWorktreeRoot: string,
  branch: string | undefined,
): string[] {
  return ['-C', submoduleWorktreeRoot, 'checkout', ...(branch ? [branch] : [])]
}

// Git's index mode for a gitlink — a submodule entry recording another repo's
// commit inside the superproject's tree.
const GITLINK_MODE = '160000'

/**
 * Parse `git ls-files --stage` output into a path → gitlink-sha map, keeping
 * only `160000` entries. Each line is `<mode> <sha> <stage>\t<path>`; a regular
 * file line carries a blob mode and is dropped.
 *
 * This is what tells a gitlink-BACKED submodule apart from a gitlink-LESS
 * reference. The keel forbids tracking an `upstream/` gitlink, so those paths
 * are absent from the index entirely.
 */
export function parseStagedGitlinks(
  lsFilesOutput: string,
): Map<string, string> {
  const out = new Map<string, string>()
  const lines = lsFilesOutput.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const tab = line.indexOf('\t')
    if (tab < 0) {
      continue
    }
    const fields = line.slice(0, tab).split(/\s+/)
    if (fields[0] !== GITLINK_MODE || !fields[1]) {
      continue
    }
    out.set(line.slice(tab + 1), fields[1])
  }
  return out
}

/**
 * The commit a materialization checks out. The `.gitmodules` `ref` field wins:
 * under the no-gitlink doctrine it IS the pin of record, and a gitlink-less
 * reference has nothing else. A submodule that predates the doctrine and still
 * carries a tracked `160000` entry falls back to that sha. Returns undefined
 * when neither exists, which the caller reports as an unresolvable pin.
 */
export function resolvePinnedCommit(
  submodule: Pick<Submodule, 'ref'>,
  gitlinkSha: string | undefined,
): string | undefined {
  return submodule.ref?.trim() || gitlinkSha
}

// The detach-vs-branch decision for `cmdClone`'s post-clone checkout: detach
// at the pinned commit, unless the submodule's tracked branch already
// resolves to that same commit — then check out the branch by name so the
// worktree stays on a branch ref instead of detached HEAD.
/**
 * Decide what `clone` does for one submodule given the on-disk state of its
 * module repo and its worktree.
 *
 * - Both nonempty: already materialized, skip quietly.
 * - Module repo only: a worktree deleted by hand or an interrupted clone.
 *   Skipping here reports success with no tree on disk — a vacuous green — so
 *   the stale module repo is discarded and the clone reruns.
 * - Worktree only: unmanaged content the tool must not clobber; skip loudly.
 * - Neither: normal clone.
 */
export function decideCloneAction(config: {
  repoNonempty: boolean
  worktreeNonempty: boolean
}): 'clone' | 'reclone' | 'skip-cloned' | 'skip-worktree-conflict' {
  const { repoNonempty, worktreeNonempty } = config
  if (repoNonempty) {
    return worktreeNonempty ? 'skip-cloned' : 'reclone'
  }
  return worktreeNonempty ? 'skip-worktree-conflict' : 'clone'
}

export function decideCloneCheckoutArgs(
  branch: string | undefined,
  submoduleCommit: string,
  branchHeadCommit: string | undefined,
): string[] {
  if (branch && branchHeadCommit === submoduleCommit) {
    return [branch]
  }
  return ['--detach', submoduleCommit]
}

// `git -C <dir> config core.worktree <dir>` argv, shared by cmdAdd + cmdClone.
export function buildCoreWorktreeConfigArgs(
  submoduleWorktreeRoot: string,
): string[] {
  return [
    '-C',
    submoduleWorktreeRoot,
    'config',
    'core.worktree',
    submoduleWorktreeRoot.replaceAll(path.sep, '/'),
  ]
}

/**
 * True when a worktree-relative path is a keel `upstream/<name>` reference.
 * `git submodule add` stages a `160000` gitlink, which the no-gitlink doctrine
 * forbids for these paths, so `add` refuses them and points at the
 * declare-then- materialize route instead.
 */
export function isUpstreamReferencePath(submoduleRelPath: string): boolean {
  const p = normalizePath(submoduleRelPath)
  return p === 'upstream' || p.startsWith('upstream/')
}

// `git -C <worktreeRoot> submodule add …` argv for cmdAdd's final step.
export function buildSubmoduleAddArgs(
  config: Pick<AddOpts, 'branch' | 'name' | 'repository'>,
  worktreeRoot: string,
  submoduleRelPath: string,
): string[] {
  const cfg = { __proto__: null, ...config } as typeof config
  return [
    '-C',
    worktreeRoot,
    'submodule',
    'add',
    ...(cfg.branch ? ['-b', cfg.branch] : []),
    ...(cfg.name ? ['--name', cfg.name] : []),
    cfg.repository,
    submoduleRelPath,
  ]
}

// `git config -f .gitmodules submodule.<name>.sparse-checkout <patterns>`
// set / unset argv for cmdSaveSparse.
export function buildSaveSparseSetArgs(
  worktreeRoot: string,
  submoduleName: string,
  sparsePatternsOneLine: string,
): string[] {
  return [
    '-C',
    worktreeRoot,
    'config',
    '-f',
    '.gitmodules',
    `submodule.${submoduleName}.sparse-checkout`,
    sparsePatternsOneLine,
  ]
}

export function buildSaveSparseUnsetArgs(
  worktreeRoot: string,
  submoduleName: string,
): string[] {
  return [
    '-C',
    worktreeRoot,
    'config',
    '-f',
    '.gitmodules',
    '--unset',
    `submodule.${submoduleName}.sparse-checkout`,
  ]
}

export function buildSaveSparseModeSetArgs(
  worktreeRoot: string,
  submoduleName: string,
  mode: string,
): string[] {
  return [
    '-C',
    worktreeRoot,
    'config',
    '-f',
    '.gitmodules',
    `submodule.${submoduleName}.sparse-mode`,
    mode,
  ]
}

export function buildSaveSparseModeUnsetArgs(
  worktreeRoot: string,
  submoduleName: string,
): string[] {
  return [
    '-C',
    worktreeRoot,
    'config',
    '-f',
    '.gitmodules',
    '--unset',
    `submodule.${submoduleName}.sparse-mode`,
  ]
}

// `git -C <dir> sparse-checkout disable` argv for cmdRestoreSparse.
export function buildSparseCheckoutDisableArgs(
  submoduleWorktreeRoot: string,
): string[] {
  return ['-C', submoduleWorktreeRoot, 'sparse-checkout', 'disable']
}

export async function cmdAdd(config: AddOpts): Promise<void> {
  config = { __proto__: null, ...config } as AddOpts
  const { repoRoot, worktreeRoot } = await getRoots()
  if (config.verbose) {
    logger.log(`worktree root: ${worktreeRoot}`)
    logger.log(`repo root: ${repoRoot}`)
  }
  const submoduleRelPath = toWorktreeRelative(worktreeRoot, config.path)
  if (isUpstreamReferencePath(submoduleRelPath)) {
    logger.error(
      `Refusing to \`submodule add\` an upstream reference at ${submoduleRelPath}.\n` +
        `  Where: ${worktreeRoot}\n` +
        `  Saw:   an \`upstream/<name>\` path; wanted: a path the keel tracks a gitlink for (\`.gitmodules\` \`ref\` + \`sha256:\` are the pin).\n` +
        `  Fix:   declare the block, then materialize it -\n` +
        `           git config -f .gitmodules submodule.${submoduleRelPath}.path ${submoduleRelPath}\n` +
        `           git config -f .gitmodules submodule.${submoduleRelPath}.url ${config.repository}\n` +
        `           node scripts/vowen/gitmodules/hash.mts --set ${submoduleRelPath} <ref> --label <name>-<version>\n` +
        `           node scripts/vowen/git/submodule/partial.mts clone ${submoduleRelPath}`,
    )
    process.exit(1)
  }
  const submoduleName = config.name ?? submoduleRelPath
  const submoduleRepoRoot = path.join(repoRoot, 'modules', submoduleName)
  if (existsSync(submoduleRepoRoot)) {
    logger.error(`submodule ${submoduleName} repo already exists!`)
    process.exit(1)
  }
  const submoduleWorktreeRoot = path.join(worktreeRoot, submoduleRelPath)
  if (
    existsSync(submoduleWorktreeRoot) &&
    readdirSync(submoduleWorktreeRoot).length > 0
  ) {
    logger.error(`${config.path} submodule worktree is nonempty!`)
    process.exit(1)
  }
  const indexCheck = (
    await readGitOutput([
      '-C',
      worktreeRoot,
      'ls-files',
      '--cached',
      submoduleRelPath,
    ])
  ).trim()
  if (indexCheck) {
    logger.error(
      `${config.path} submodule worktree is nonempty in the index!\n` +
        `You might need to \`git rm\` that directory first.`,
    )
    process.exit(1)
  }
  if (!config.dryRun) {
    mkdirSync(path.dirname(submoduleRepoRoot), { recursive: true })
    mkdirSync(submoduleWorktreeRoot, { recursive: true })
  }
  await runGit(
    config,
    buildAddCloneArgs(config, submoduleRepoRoot, submoduleWorktreeRoot),
  )
  await runGit(config, buildCheckoutArgs(submoduleWorktreeRoot, config.branch))
  await runGit(config, buildCoreWorktreeConfigArgs(submoduleWorktreeRoot))
  await runGit(
    config,
    buildSubmoduleAddArgs(config, worktreeRoot, submoduleRelPath),
  )
}

// Ready one submodule's private repo dir and worktree dir for a clone, or
// report why the clone must be skipped. A stale module repo whose worktree is
// empty is discarded and re-cloned; a nonempty worktree is never overwritten.
function prepareSubmoduleCloneDirs(config: {
  opts: CloneOpts
  submodule: Submodule
  submoduleRelPath: string
  submoduleRepoRoot: string
  submoduleWorktreeRoot: string
}): 'ready' | 'skip' {
  const {
    opts,
    submodule,
    submoduleRelPath,
    submoduleRepoRoot,
    submoduleWorktreeRoot,
  } = config
  const repoNonempty =
    existsSync(submoduleRepoRoot) && readdirSync(submoduleRepoRoot).length > 0
  const worktreeNonempty =
    existsSync(submoduleWorktreeRoot) &&
    readdirSync(submoduleWorktreeRoot).length > 0
  const action = decideCloneAction({ repoNonempty, worktreeNonempty })
  if (action === 'skip-cloned') {
    if (opts.verbose) {
      logger.log(`submodule ${submodule.name} repo already exists; skipping`)
    }
    return 'skip'
  }
  if (action === 'skip-worktree-conflict') {
    logger.error(
      `${submoduleRelPath} submodule worktree is nonempty! Skipping.`,
    )
    return 'skip'
  }
  if (action === 'reclone') {
    logger.warn(
      `${submodule.name} module repo exists but its worktree at ${submoduleRelPath} is empty; discarding the stale module repo and re-cloning`,
    )
    if (!opts.dryRun) {
      safeDeleteSync(submoduleRepoRoot, { recursive: true })
    }
  }
  if (!opts.dryRun) {
    mkdirSync(path.dirname(submoduleRepoRoot), { recursive: true })
    mkdirSync(submoduleWorktreeRoot, { recursive: true })
  }
  return 'ready'
}

// Apply a freshly cloned submodule's sparse patterns, then check it out at the
// commit its pin names. Exits the process when no pin can be resolved: a
// submodule left on whatever the clone's default branch happened to be is an
// unpinned dependency, which the keel never ships.
async function checkoutSubmoduleAtPin(config: {
  gitlinkSha: string | undefined
  opts: CloneOpts
  submodule: Submodule
  submoduleRelPath: string
  submoduleWorktreeRoot: string
  worktreeRoot: string
}): Promise<void> {
  const {
    gitlinkSha,
    opts,
    submodule,
    submoduleRelPath,
    submoduleWorktreeRoot,
    worktreeRoot,
  } = config
  const sparsePatterns = submodule['sparse-checkout']
  if (sparsePatterns) {
    await applySparsePatterns(submoduleWorktreeRoot, sparsePatterns, {
      ...opts,
      mode: submodule['sparse-mode'],
    })
    logger.log(`Applied sparse-checkout patterns: ${sparsePatterns}`)
  }
  // The commit to check out: the `.gitmodules` `ref` pin, else the tracked
  // gitlink sha for a submodule that still carries one.
  const submoduleCommit = resolvePinnedCommit(submodule, gitlinkSha)
  if (!submoduleCommit) {
    logger.error(
      `Cannot resolve a pinned commit for ${submodule.name}.\n` +
        `  Where: ${path.join(worktreeRoot, '.gitmodules')}, section [submodule "${submodule.name}"]\n` +
        `  Saw:   no \`ref =\` field and no tracked 160000 gitlink at ${submoduleRelPath}.\n` +
        `  Fix:   node scripts/vowen/gitmodules/hash.mts --set ${submoduleRelPath} <ref> --label <name>-<version>`,
    )
    process.exit(1)
  }
  if (opts.verbose) {
    logger.log(`${submodule.name} submodule sha1 is ${submoduleCommit}`)
  }
  let branchHeadCommit: string | undefined
  if (submodule.branch && !opts.dryRun) {
    branchHeadCommit = (
      await readGitOutput([
        '-C',
        submoduleWorktreeRoot,
        'rev-parse',
        submodule.branch,
      ])
    ).trim()
    if (opts.verbose) {
      logger.log(
        `${submoduleRelPath} branch ${submodule.branch} is at sha1 ${branchHeadCommit}`,
      )
    }
  }
  const checkoutArgs = decideCloneCheckoutArgs(
    submodule.branch,
    submoduleCommit,
    branchHeadCommit,
  )
  await runGit(opts, ['-C', submoduleWorktreeRoot, 'checkout', ...checkoutArgs])
}

export async function cmdClone(config: CloneOpts): Promise<void> {
  config = { __proto__: null, ...config } as CloneOpts
  const { repoRoot, worktreeRoot } = await getRoots()
  if (config.verbose) {
    logger.log(`worktree root: ${worktreeRoot}`)
    logger.log(`repo root: ${repoRoot}`)
  }
  const gitmodules = await readGitmodules(config, worktreeRoot)
  const relPaths: string[] = config.paths.length
    ? config.paths.map(p => toWorktreeRelative(worktreeRoot, p))
    : [...gitmodules.byPath.keys()]
  // `git submodule init` copies a submodule's url into `.git/config` so
  // `git submodule update` can drive it — and it takes a PATHSPEC, so it errors
  // "pathspec '<path>' did not match any file(s) known to git" on a path with no
  // index entry. A keel `upstream/<name>` reference has no gitlink by doctrine,
  // so it is exactly that case, and an unconditional init aborted the whole
  // clone. Init only the gitlink-BACKED subset; a gitlink-less reference needs
  // no init because this command clones it directly from the `.gitmodules` url.
  const gitlinks = parseStagedGitlinks(
    await readGitOutput([
      '-C',
      worktreeRoot,
      'ls-files',
      '--stage',
      '--',
      ...relPaths,
    ]),
  )
  const trackedPaths = relPaths.filter(p => gitlinks.has(p))
  if (trackedPaths.length) {
    await runGit(config, ['submodule', 'init', ...trackedPaths])
  }
  let skipped = 0
  let processed = 0
  for (let i = 0, { length } = relPaths; i < length; i += 1) {
    const submoduleRelPath = relPaths[i]!
    const submodule = gitmodules.byPath.get(submoduleRelPath)
    if (!submodule) {
      logger.error(
        `Couldn't find ${submoduleRelPath} in .gitmodules! Skipping.`,
      )
      skipped += 1
      continue
    }
    const submoduleRepoRoot = path.join(repoRoot, 'modules', submodule.name)
    const submoduleWorktreeRoot = path.join(worktreeRoot, submoduleRelPath)
    const prepared = prepareSubmoduleCloneDirs({
      opts: config,
      submodule,
      submoduleRelPath,
      submoduleRepoRoot,
      submoduleWorktreeRoot,
    })
    if (prepared === 'skip') {
      skipped += 1
      continue
    }
    const url = submodule.url
    if (!url) {
      logger.error(`Submodule ${submodule.name} missing url; skipping`)
      skipped += 1
      continue
    }
    await runGit(
      config,
      buildSubmoduleCloneArgs(
        submodule,
        url,
        submoduleRepoRoot,
        submoduleWorktreeRoot,
      ),
    )
    await checkoutSubmoduleAtPin({
      gitlinkSha: gitlinks.get(submoduleRelPath),
      opts: config,
      submodule,
      submoduleRelPath,
      submoduleWorktreeRoot,
      worktreeRoot,
    })
    await runGit(config, buildCoreWorktreeConfigArgs(submoduleWorktreeRoot))
    processed += 1
  }
  logger.log(`Cloned ${processed} submodules and skipped ${skipped}.`)
}

export async function cmdSaveSparse(config: SaveOrRestoreOpts): Promise<void> {
  config = { __proto__: null, ...config } as SaveOrRestoreOpts
  const { worktreeRoot } = await getRoots()
  const gitmodules = await readGitmodules(config, worktreeRoot)
  const relPaths: string[] = config.paths.length
    ? config.paths.map(p => toWorktreeRelative(worktreeRoot, p))
    : [...gitmodules.byPath.keys()]
  for (let i = 0, { length } = relPaths; i < length; i += 1) {
    const submoduleRelPath = relPaths[i]!
    const submodule = gitmodules.byPath.get(submoduleRelPath)
    if (!submodule) {
      logger.error(
        `Couldn't find ${submoduleRelPath} in .gitmodules! Skipping.`,
      )
      continue
    }
    const submoduleWorktreeRoot = path.join(worktreeRoot, submoduleRelPath)
    if (
      !existsSync(submoduleWorktreeRoot) ||
      readdirSync(submoduleWorktreeRoot).length === 0
    ) {
      logger.error(`${submoduleRelPath} submodule worktree is empty! Skipping.`)
      continue
    }
    const sparseEnabled = (
      await readGitOutput(
        ['-C', submoduleWorktreeRoot, 'config', 'core.sparseCheckout'],
        { okReturnCodes: [0, 1] },
      )
    ).trim()
    if (sparseEnabled === 'true') {
      const sparsePatterns = (
        await readGitOutput([
          '-C',
          submoduleWorktreeRoot,
          'sparse-checkout',
          'list',
        ])
      ).trim()
      await runGit(
        config,
        buildSaveSparseSetArgs(
          worktreeRoot,
          submodule.name,
          sparsePatterns.replaceAll('\n', ' '),
        ),
      )
      const sparseMode = (
        await readGitOutput(
          ['-C', submoduleWorktreeRoot, 'config', 'core.sparseCheckoutCone'],
          { okReturnCodes: [0, 1] },
        )
      ).trim()
      if (sparseMode === 'false') {
        await runGit(
          config,
          buildSaveSparseModeSetArgs(worktreeRoot, submodule.name, 'no-cone'),
        )
      } else {
        await runGit(
          config,
          buildSaveSparseModeUnsetArgs(worktreeRoot, submodule.name),
          { okReturnCodes: [0, 5] },
        )
      }
      logger.log(`Saved sparse-checkout patterns for ${submodule.name}.`)
    } else {
      await runGit(
        config,
        buildSaveSparseUnsetArgs(worktreeRoot, submodule.name),
        { okReturnCodes: [0, 5] },
      )
      await runGit(
        config,
        buildSaveSparseModeUnsetArgs(worktreeRoot, submodule.name),
        { okReturnCodes: [0, 5] },
      )
      logger.log(`Sparse checkout not enabled for ${submodule.name}.`)
    }
  }
}

export async function cmdRestoreSparse(
  config: SaveOrRestoreOpts,
): Promise<void> {
  config = { __proto__: null, ...config } as SaveOrRestoreOpts
  const { worktreeRoot } = await getRoots()
  const gitmodules = await readGitmodules(config, worktreeRoot)
  const relPaths: string[] = config.paths.length
    ? config.paths.map(p => toWorktreeRelative(worktreeRoot, p))
    : [...gitmodules.byPath.keys()]
  for (let i = 0, { length } = relPaths; i < length; i += 1) {
    const submoduleRelPath = relPaths[i]!
    const submodule = gitmodules.byPath.get(submoduleRelPath)
    if (!submodule) {
      logger.error(
        `Couldn't find ${submoduleRelPath} in .gitmodules! Skipping.`,
      )
      continue
    }
    const submoduleWorktreeRoot = path.join(worktreeRoot, submoduleRelPath)
    if (
      !existsSync(submoduleWorktreeRoot) ||
      readdirSync(submoduleWorktreeRoot).length === 0
    ) {
      logger.error(`${submoduleRelPath} submodule worktree is empty! Skipping.`)
      continue
    }
    const sparsePatterns = submodule['sparse-checkout']
    if (sparsePatterns) {
      await applySparsePatterns(submoduleWorktreeRoot, sparsePatterns, {
        ...config,
        mode: submodule['sparse-mode'],
      })
      logger.log(`Applied sparse-checkout patterns for ${submodule.name}.`)
    } else {
      await runGit(
        config,
        buildSparseCheckoutDisableArgs(submoduleWorktreeRoot),
      )
      logger.log(`Sparse checkout disabled for ${submodule.name}.`)
    }
  }
}
