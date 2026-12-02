/*
 * @file Multi-package `npm workspace` layout resolution for the publish engine.
 *   A repo's publishable npm surface is DERIVED, never declared twice: the
 *   pnpm-workspace.yaml `packages:` globs name the members, `private: false`
 *   (absent) + name + version marks a member publishable, and the
 *   `<package>/scripts/make-npm-dirs.mts` + `<package>/npm/<platformId>/`
 *   convention marks generated platform packages (napi prebuilt-binary
 *   carriers) even when they are not workspace members themselves. Layout
 *   kinds:
 *
 *   - `single` — the root manifest is publishable (or redirects via
 *     `publishConfig.directory`), the vowen-lib / vowen-registry shape. The
 *     existing single-subject machinery owns everything; this module changes
 *     NOTHING for these repos.
 *   - `multi` — the root manifest is private/versionless and the publishable
 *     packages are workspace members (decmpfs: `napi/decmpfs` +
 *     `napi/decmpfs/npm/<platformId>`; stuie: `packages/*` +
 *     `packages/core/npm/<platformId>`). The MAIN package anchors the registry
 *     history; the version source is the root manifest when it carries a
 *     version, else the main package; every publishable manifest moves in
 *     lockstep. The pure planning helpers over a resolved layout (lockstep
 *     writes, publish order, hollow detection) live in workspace-plan.mts; the
 *     fs-reading resolvers here fail LOUD (What / Where / Saw-vs-wanted / Fix),
 *     never silently fall back to a private root manifest.
 *
 *   DEPENDENCY-FREE BY DESIGN: node builtins plus the dep-0 leaves
 *   `lib/workspace-yaml.mts`, `_shared/release-subject.mts`, and
 *   `_shared/unix-path.mts` — no external runtime dependencies. The release-reconcile
 *   gap job resolves its npm subject through `resolveNpmWorkspaceLayout` on a
 *   bare depth-1 checkout with no `pnpm install`, so ONE layout resolver serves
 *   both the installed publish engine and the dep-0 healer. Keep it that way:
 *   an external dependency here blinds the healer on every private-root
 *   workspace repo.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { parseListBlock } from '../../lib/workspace-yaml.mts'
import { resolveReleaseSubject } from '../../release/subject.mts'
import { toUnixPath } from '../../fs/unix-path.mts'

import type { ReleaseSubject } from '../../release/subject.mts'

export interface WorkspaceManifestShape {
  bin?: string | Record<string, string> | undefined
  cpu?: string[] | undefined
  dependencies?: Record<string, string> | undefined
  exports?: unknown | undefined
  files?: string[] | undefined
  main?: string | undefined
  module?: string | undefined
  name?: string | undefined
  optionalDependencies?: Record<string, string> | undefined
  os?: string[] | undefined
  peerDependencies?: Record<string, string> | undefined
  private?: boolean | undefined
  publishConfig?: { directory?: unknown | undefined } | undefined
  repository?: string | { url?: string | undefined } | undefined
  types?: string | undefined
  typings?: string | undefined
  version?: string | undefined
}

export interface WorkspacePackage {
  dir: string
  /**
   * Absolute path of this package's platform-package generator
   * (`<dir>/scripts/make-npm-dirs.mts`) when it owns generated
   * `npm/<platformId>/` dirs. The engine INVOKES it, never reimplements it.
   */
  generatorPath: string | undefined
  manifest: WorkspaceManifestShape
  manifestPath: string
  name: string
  /**
   * True for a generated platform package — a publishable dir under another
   * publishable package's `npm/` directory, carrying a prebuilt payload.
   */
  platform: boolean
  /**
   * Owning loader package's name when `platform` is true.
   */
  platformOwner: string | undefined
  relDir: string
  relManifestPath: string
  version: string
}

export interface WorkspaceVersionSource {
  /**
   * The package name whose registry history anchors the release.
   */
  name: string
  relManifestPath: string
  version: string
}

export interface NpmWorkspaceLayout {
  kind: 'multi' | 'single'
  /**
   * The registry-anchor package for a multi layout; undefined for single.
   */
  main: WorkspacePackage | undefined
  /**
   * Publishable packages for a multi layout; empty for single.
   */
  packages: WorkspacePackage[]
  repository: string | { url?: string | undefined } | undefined
  rootPath: string
  /**
   * The resolved single-package publish subject; undefined for multi.
   */
  subject: ReleaseSubject | undefined
  versionSource: WorkspaceVersionSource
}

const GENERATOR_REL_PATH = path.join('scripts', 'make-npm-dirs.mts')
const WORKSPACE_CONFIG_PATH = path.join('.vowen', 'npm-workspace.json')

export interface NpmWorkspaceConfig {
  schemaVersion: 1
  mainPackage: string
}

/**
 * Read the optional release anchor for a multi-package npm workspace.
 */
export function readNpmWorkspaceConfig(
  rootPath: string,
): NpmWorkspaceConfig | undefined {
  const configPath = path.join(rootPath, WORKSPACE_CONFIG_PATH)
  if (!existsSync(configPath)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
  } catch {
    throw new Error(
      `Invalid npm workspace config at ${configPath}: expected JSON.`,
    )
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    (parsed as Record<string, unknown>).schemaVersion !== 1 ||
    typeof (parsed as Record<string, unknown>).mainPackage !== 'string' ||
    (parsed as Record<string, string>).mainPackage === ''
  ) {
    throw new Error(
      `Invalid npm workspace config at ${configPath}: expected schemaVersion 1 and a mainPackage name.`,
    )
  }
  return parsed as NpmWorkspaceConfig
}

/**
 * One package.json read, tolerant by design: an absent or unparseable manifest
 * yields `undefined` so a caller can distinguish "no manifest here" from a
 * manifest that says something. Exported so the release-reconcile gap job reads
 * a root manifest through the SAME reader the layout resolver uses instead of
 * hand-rolling a second JSON read of the same file.
 */
export function readManifest(
  manifestPath: string,
): WorkspaceManifestShape | undefined {
  let raw: string
  try {
    raw = readFileSync(manifestPath, 'utf8')
  } catch {
    return undefined
  }
  try {
    return JSON.parse(raw) as WorkspaceManifestShape
  } catch {
    return undefined
  }
}

function isPublishableManifest(
  manifest: WorkspaceManifestShape | undefined,
): manifest is WorkspaceManifestShape & { name: string; version: string } {
  return (
    !!manifest &&
    manifest.private !== true &&
    typeof manifest.name === 'string' &&
    manifest.name.length > 0 &&
    typeof manifest.version === 'string' &&
    manifest.version.length > 0
  )
}

/**
 * Expand one pnpm-workspace `packages:` glob against the real tree. Segment
 * -wise: a `*` segment expands to every child directory at that depth
 * (matching pnpm's single-level semantics for `dir/*`); literal segments must
 * exist. `**` is not expanded — the vowen's workspace files use literal paths
 * and single-level `dir/*` globs only. Exported for tests.
 */
export function expandWorkspaceGlob(rootPath: string, glob: string): string[] {
  const segments = toUnixPath(glob).split('/').filter(Boolean)
  let dirs = [rootPath]
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    const next: string[] = []
    for (let j = 0, dirCount = dirs.length; j < dirCount; j += 1) {
      const dir = dirs[j]!
      if (segment === '*') {
        let children: string[]
        try {
          children = readdirSync(dir, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => path.join(dir, entry.name))
        } catch {
          continue
        }
        next.push(...children.toSorted())
      } else if (segment.includes('*')) {
        // Partial-wildcard segment (`@*`, `pkg-*`) — vowen workspace files use
        // the scope form (`packages/npm/@*/*`). Match child dirs on the
        // literal prefix + suffix around a single `*`.
        const star = segment.indexOf('*')
        const prefix = segment.slice(0, star)
        const suffix = segment.slice(star + 1)
        let children: string[]
        try {
          children = readdirSync(dir, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
        } catch {
          continue
        }
        const matched = children
          .filter(
            name =>
              name.length >= prefix.length + suffix.length &&
              name.startsWith(prefix) &&
              name.endsWith(suffix),
          )
          .toSorted()
          .map(name => path.join(dir, name))
        next.push(...matched)
      } else {
        const child = path.join(dir, segment)
        if (existsSync(child)) {
          next.push(child)
        }
      }
    }
    dirs = next
  }
  return dirs
}

/**
 * Discover the repo's publishable workspace packages: expand the
 * pnpm-workspace.yaml `packages:` globs (honoring `!` negations), keep the
 * dirs whose manifest is publishable (`private` !== true, has name +
 * version), then add generated platform packages by convention — any
 * publishable `npm/<platformId>/` dir under a discovered package that owns a
 * `scripts/make-npm-dirs.mts` generator — even when those dirs are not
 * workspace members, the stuie shape. Deduped by dir, sorted by relDir.
 */
interface WorkspaceMembership {
  excluded: Set<string>
  included: Set<string>
}

// The pnpm-workspace.yaml `packages:` globs, expanded to concrete dirs and
// split by the `!` negation marker.
function readWorkspaceMembership(rootPath: string): WorkspaceMembership {
  const workspaceYamlPath = path.join(rootPath, 'pnpm-workspace.yaml')
  let globs: string[] = []
  if (existsSync(workspaceYamlPath)) {
    globs = parseListBlock(readFileSync(workspaceYamlPath, 'utf8'), {
      blockKey: 'packages',
    })
  }
  const included = new Set<string>()
  const excluded = new Set<string>()
  for (let i = 0, { length } = globs; i < length; i += 1) {
    const glob = globs[i]!
    const negated = glob.startsWith('!')
    const target = negated ? excluded : included
    const dirs = expandWorkspaceGlob(rootPath, negated ? glob.slice(1) : glob)
    for (let j = 0, dirCount = dirs.length; j < dirCount; j += 1) {
      target.add(dirs[j]!)
    }
  }
  return { excluded, included }
}

// Generated platform packages by convention: a generator-owning package's
// `npm/<platformId>/` children are publishable platform packages even when the
// workspace globs don't list them (stuie's packages/core/npm/*).
function generatedPlatformDirs(owners: readonly WorkspacePackage[]): string[] {
  const out: string[] = []
  for (let i = 0, { length } = owners; i < length; i += 1) {
    const owner = owners[i]!
    if (!owner.generatorPath) {
      continue
    }
    const npmDir = path.join(owner.dir, 'npm')
    if (!existsSync(npmDir)) {
      continue
    }
    const entries = readdirSync(npmDir, { withFileTypes: true })
    for (let j = 0, entryCount = entries.length; j < entryCount; j += 1) {
      const entry = entries[j]!
      if (entry.isDirectory()) {
        out.push(path.join(npmDir, entry.name))
      }
    }
  }
  return out
}

// Classify platform packages: any publishable package under another publishable
// package's `npm/` dir carries that owner's prebuilt payload.
function markPlatformOwnership(packages: readonly WorkspacePackage[]): void {
  for (let i = 0, { length } = packages; i < length; i += 1) {
    const pkg = packages[i]!
    for (let j = 0; j < packages.length; j += 1) {
      const owner = packages[j]!
      if (
        pkg !== owner &&
        toUnixPath(pkg.dir).startsWith(
          `${toUnixPath(path.join(owner.dir, 'npm'))}/`,
        )
      ) {
        pkg.platform = true
        pkg.platformOwner = owner.name
        break
      }
    }
  }
}

export function discoverWorkspacePackages(
  rootPath: string,
): WorkspacePackage[] {
  const { excluded, included } = readWorkspaceMembership(rootPath)
  const byDir = new Map<string, WorkspacePackage>()
  function addPackage(dir: string): WorkspacePackage | undefined {
    const known = byDir.get(dir)
    if (known) {
      return known
    }
    const manifestPath = path.join(dir, 'package.json')
    const manifest = readManifest(manifestPath)
    if (!isPublishableManifest(manifest)) {
      return undefined
    }
    const generatorPath = path.join(dir, GENERATOR_REL_PATH)
    const pkg: WorkspacePackage = {
      dir,
      generatorPath: existsSync(generatorPath) ? generatorPath : undefined,
      manifest,
      manifestPath,
      name: manifest.name,
      platform: false,
      platformOwner: undefined,
      relDir: toUnixPath(path.relative(rootPath, dir)),
      relManifestPath: toUnixPath(path.relative(rootPath, manifestPath)),
      version: manifest.version,
    }
    byDir.set(dir, pkg)
    return pkg
  }
  for (const dir of included) {
    if (dir === rootPath || excluded.has(dir)) {
      continue
    }
    addPackage(dir)
  }
  const platformDirs = generatedPlatformDirs([...byDir.values()])
  for (let i = 0, { length } = platformDirs; i < length; i += 1) {
    addPackage(platformDirs[i]!)
  }
  const packages = [...byDir.values()]
  markPlatformOwnership(packages)
  return packages.toSorted((a, b) => a.relDir.localeCompare(b.relDir))
}

function selectMainPackage(
  packages: readonly WorkspacePackage[],
  rootPath: string,
  configuredMainPackage?: string,
): WorkspacePackage {
  const loaders = packages.filter(pkg => !pkg.platform)
  if (configuredMainPackage !== undefined) {
    const selected = loaders.find(pkg => pkg.name === configuredMainPackage)
    if (!selected) {
      throw new Error(
        `Cannot resolve npm workspace main package.\n` +
          `  Where: ${path.join(rootPath, WORKSPACE_CONFIG_PATH)}\n` +
          `  Saw: ${configuredMainPackage} is not a publishable workspace package.\n` +
          `  Fix: set mainPackage to one of ${loaders.map(pkg => pkg.name).join(', ') || 'the published workspace packages'}.`,
      )
    }
    return selected
  }
  if (loaders.length === 1) {
    return loaders[0]!
  }
  const generatorOwners = loaders.filter(pkg => pkg.generatorPath)
  if (generatorOwners.length === 1) {
    return generatorOwners[0]!
  }
  throw new Error(
    `Cannot determine the MAIN npm package for this workspace.\n` +
      `  Where: ${path.join(rootPath, 'pnpm-workspace.yaml')}\n` +
      `  Saw vs wanted: ${loaders.length} non-platform publishable ` +
      `package(s) (${loaders.map(pkg => pkg.name).join(', ') || 'none'}) and ` +
      `${generatorOwners.length} generator owner(s); wanted exactly one of either.\n` +
      `  Fix: keep exactly one workspace package owning the ` +
      `scripts/make-npm-dirs.mts generator, or mark the rest "private": true.`,
  )
}

// The `single` layout over a resolved release subject. `relManifestPath`
// overrides the derived path for the private-versioned-root shape, whose
// version lives in the root manifest by definition.
function singleLayoutForSubject(
  rootPath: string,
  relManifestPath: string | undefined,
): NpmWorkspaceLayout {
  const subject = resolveReleaseSubject(rootPath)
  return {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: subject.repository,
    rootPath,
    subject,
    versionSource: {
      name: subject.name,
      relManifestPath:
        relManifestPath ??
        toUnixPath(path.relative(rootPath, subject.manifestPath)),
      version: subject.version,
    },
  }
}

// No publishable workspace member: a private but VERSIONED root is the
// bump-only shape (the vowen itself) and stays the subject; anything else
// has no publish subject at all and must fail loud.
function resolveRootOnlyLayout(
  rootPath: string,
  root: WorkspaceManifestShape | undefined,
  rootManifestPath: string,
): NpmWorkspaceLayout {
  if (typeof root?.version === 'string' && root.version) {
    return singleLayoutForSubject(rootPath, 'package.json')
  }
  throw new Error(
    `No publishable npm package found in this repo.\n` +
      `  Where: ${rootManifestPath}\n` +
      `  Saw vs wanted: no publishable root or workspace package.\n` +
      `  Fix: give the publishable package a name + version (drop ` +
      `"private": true), or list its directory under packages: in ` +
      `pnpm-workspace.yaml.`,
  )
}

// A 0.0.0 root is the private-placeholder convention (the root never bumps and
// never publishes) — versionless for layout purposes, so the MAIN member is the
// version source and release versions live on the package that actually ships.
function multiVersionSource(
  root: WorkspaceManifestShape | undefined,
  main: WorkspacePackage,
): WorkspaceVersionSource {
  const rootHasVersion =
    typeof root?.version === 'string' &&
    !!root.version &&
    root.version !== '0.0.0'
  return {
    name: main.name,
    relManifestPath: rootHasVersion ? 'package.json' : main.relManifestPath,
    version: rootHasVersion ? String(root!.version) : main.version,
  }
}

/**
 * Resolve the repo's `npm publish` layout. `single` — byte-identical to the
 * existing engine behavior — whenever the root manifest is itself publishable
 * or redirects via `publishConfig.directory`. `multi` when the root is
 * private/versionless and publishable workspace members exist. Throws LOUD
 * when neither shape resolves (a versionless root with no publishable
 * members) — a publish must never guess its subject.
 */
export function resolveNpmWorkspaceLayout(
  rootPath: string,
): NpmWorkspaceLayout {
  const rootManifestPath = path.join(rootPath, 'package.json')
  const root = readManifest(rootManifestPath)
  const rootRedirects = root?.publishConfig?.directory !== undefined
  if (rootRedirects) {
    return singleLayoutForSubject(rootPath, undefined)
  }
  const workspacePackages = discoverWorkspacePackages(rootPath)
  if (isPublishableManifest(root) && workspacePackages.length === 0) {
    return singleLayoutForSubject(rootPath, undefined)
  }
  const packages = isPublishableManifest(root)
    ? [
        ...workspacePackages,
        {
          dir: rootPath,
          manifest: root,
          manifestPath: rootManifestPath,
          name: root.name,
          platform: false,
          platformOwner: undefined,
          relDir: '.',
          relManifestPath: 'package.json',
          version: root.version,
        },
      ].toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    : workspacePackages
  if (packages.length === 0) {
    return resolveRootOnlyLayout(rootPath, root, rootManifestPath)
  }
  const configured = readNpmWorkspaceConfig(rootPath)
  const main = selectMainPackage(packages, rootPath, configured?.mainPackage)
  return {
    kind: 'multi',
    main,
    packages,
    repository: root?.repository ?? main.manifest.repository,
    rootPath,
    subject: undefined,
    versionSource: multiVersionSource(root, main),
  }
}

/**
 * The set of package names this repo publishes — the approve flow's
 * "ours" filter. Single layout: the subject name. Multi: every publishable
 * member.
 */
export function workspacePublishableNames(rootPath: string): Set<string> {
  const layout = resolveNpmWorkspaceLayout(rootPath)
  if (layout.kind === 'single') {
    return new Set([layout.versionSource.name])
  }
  return new Set(layout.packages.map(pkg => pkg.name))
}

/**
 * Find the publishable package, or single subject, that publishes `name`.
 * Returns its directory + platform flag, or undefined when this repo does not
 * publish `name`, the cross-repo staged-entry case.
 */
export function findWorkspacePackageByName(
  layout: NpmWorkspaceLayout,
  name: string,
): WorkspacePackage | undefined {
  if (layout.kind === 'single') {
    const subject = layout.subject
    if (!subject || subject.name !== name) {
      return undefined
    }
    const manifest = readManifest(subject.manifestPath)
    if (!manifest || manifest.name !== name) {
      return undefined
    }
    return {
      dir: subject.dir,
      generatorPath: undefined,
      manifest,
      manifestPath: subject.manifestPath,
      name,
      platform: false,
      platformOwner: undefined,
      relDir: toUnixPath(path.relative(layout.rootPath, subject.dir)),
      relManifestPath: toUnixPath(
        path.relative(layout.rootPath, subject.manifestPath),
      ),
      version: subject.version,
    }
  }
  return layout.packages.find(pkg => pkg.name === name)
}
