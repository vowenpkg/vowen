/**
 * @file What a bump acts on, lifted out of `bump.mts` main(). The publish
 *   layout decides the subject: a single-package repo bumps its publish
 *   subject; a multi-package workspace (private/versionless root, publishable
 *   members) bumps its VERSION SOURCE — root when it carries a version, else
 *   the main package — and writes every publishable manifest in lockstep.
 *   Resolution refuses loud when the repo has no publishable subject at all, or
 *   when the subject carries no version field.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { resolveNpmWorkspaceLayout } from '../../registry/npm/workspace.mts'

import type { NpmWorkspaceLayout } from '../../registry/npm/workspace.mts'

export interface PackageJsonShape {
  name?: string | undefined
  repository?: { url?: string | undefined } | string | undefined
  version?: string | undefined
}

/**
 * The subject a bump writes to, or the reason it refuses to name one.
 */
export type BumpSubjectResolution =
  | { readonly kind: 'refuse'; readonly message: string }
  | {
      readonly changelogPath: string
      readonly kind: 'subject'
      readonly layout: NpmWorkspaceLayout
      readonly manifestPath: string
      readonly manifestVersion: string
      readonly packageJsonRaw: string
      readonly pkg: PackageJsonShape
    }

/**
 * Read the root manifest and the publish layout, and name the manifest whose
 * `version` field anchors the release.
 */
export function resolveBumpSubject(rootPath: string): BumpSubjectResolution {
  const layout = resolveNpmWorkspaceLayout(rootPath)
  const manifestPath = layout.versionSource.relManifestPath
  const packageJsonRaw = readFileSync(
    path.join(
      rootPath,
      layout.kind === 'single' ? manifestPath : 'package.json',
    ),
    'utf8',
  )
  const pkg: PackageJsonShape =
    layout.kind === 'multi'
      ? {
          name: layout.versionSource.name,
          repository: layout.repository,
          version: layout.versionSource.version,
        }
      : (JSON.parse(packageJsonRaw) as PackageJsonShape)
  if (layout.subject?.redirected) {
    pkg.repository ??= layout.repository
  }
  if (!pkg.version) {
    return { kind: 'refuse', message: 'package.json has no version field.' }
  }
  return {
    changelogPath:
      layout.subject?.changelogPath ?? path.join(rootPath, 'CHANGELOG.md'),
    kind: 'subject',
    layout,
    manifestPath,
    manifestVersion: pkg.version,
    packageJsonRaw,
    pkg,
  }
}

/**
 * The repository URL, whichever of the two manifest shapes carries it.
 */
export function packageRepositoryUrl(
  pkg: PackageJsonShape,
): string | undefined {
  return typeof pkg.repository === 'string'
    ? pkg.repository
    : pkg.repository?.url
}
