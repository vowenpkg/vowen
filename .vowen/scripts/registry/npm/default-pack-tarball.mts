import { existsSync } from 'node:fs'
import path from 'node:path'

import { withPinnedReadme } from '../pin-readme.mts'
import { withPrunedPackManifest } from './pack-manifest.mts'
import { packWorkspaceMemberTarball } from './staged-workspace.mts'
import { readManifest, resolveNpmWorkspaceLayout } from './workspace.mts'
import { checkPackageBinEol } from './pack-bin-attributes.mts'
import { resolveReleaseSubject } from '../../release/subject.mts'
import { resolvePnpmCommand } from '../../process/pnpm-command.mts'
import { logger, rootPath, runCapture } from '../shared.mts'

import type { ReleaseSubject } from '../../release/subject.mts'

// The README-pin bracket target for a publish subject: the pinned README is
// the one that PACKS — the subject's, not the repo root's when
// publishConfig.directory redirects the publish.
export function pinTargetFor(subject: ReleaseSubject): {
  readmePath: string
  repository: string | { url?: string | undefined } | undefined
  rootPath: string
  version: string
} {
  return {
    readmePath: path.relative(subject.rootPath, subject.readmePath),
    repository: subject.repository,
    rootPath: subject.rootPath,
    version: subject.version,
  }
}

/**
 * A tarball provider: resolves the scan-subject bytes for `name@version` to a
 * path, or undefined when this source has nothing (a staged entry with no
 * tarballUrl, a failed download).
 */
export interface PackTarballOptions {
  env?: NodeJS.ProcessEnv | undefined
  root?: string | undefined
}

/**
 * Pack `<name>@<version>` from the repo root and return the tarball path, or
 * undefined if the pack failed / produced no file. pnpm pack names the tarball
 * `<scope-stripped-name>-<version>.tgz` and writes it into the subject
 * directory when publishConfig.directory redirects the publish.
 */
export async function defaultPackTarball(
  name: string,
  version: string,
  options?: PackTarballOptions | undefined,
): Promise<string | undefined> {
  const opts: PackTarballOptions = { ...options }
  Object.setPrototypeOf(opts, null)
  const root = opts.root ?? rootPath
  const layout = resolveNpmWorkspaceLayout(root)
  if (layout.kind === 'multi') {
    return await packWorkspaceMemberTarball(layout, name, version, {
      env: opts.env,
    })
  }
  const subject = resolveReleaseSubject(root)
  if (subject.name !== name) {
    logger.fail(
      `Refusing to pack ${name}@${version} from ${root}: this repo's ` +
        `package is ${subject.name}. A cross-repo pack would pin the README ` +
        `against the wrong repository/version. Run the publish flow from ` +
        `${name}'s own repo.`,
    )
    return undefined
  }
  const manifest = readManifest(subject.manifestPath)
  if (!manifest) {
    logger.fail(`Cannot pack ${name}@${version}: package.json is unreadable.`)
    return undefined
  }
  const problems = await checkPackageBinEol(subject.dir, manifest)
  if (problems.length > 0) {
    const shown = problems.map(value => JSON.stringify(value)).join(', ')
    logger.fail(
      `Cannot pack ${name}@${version}: package bin entries must resolve ` +
        `to eol=lf in .gitattributes (${shown}).`,
    )
    return undefined
  }
  const packed = await withPinnedReadme(
    { ...pinTargetFor(subject), version },
    () =>
      withPrunedPackManifest(subject.dir, () => {
        const command = resolvePnpmCommand([
          'pack',
          '--config.ignore-scripts=true',
        ])
        return runCapture(command.command, command.args, root, {
          env: opts.env,
        })
      }),
  )
  const tarballName = `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
  for (const dir of [subject.packDir, root]) {
    const tarballPath = path.join(dir, tarballName)
    if (packed.code === 0 && existsSync(tarballPath)) {
      return tarballPath
    }
  }
  return undefined
}
