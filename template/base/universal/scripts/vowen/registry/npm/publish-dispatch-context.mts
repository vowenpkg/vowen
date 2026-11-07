import path from 'node:path'
import { parseArgs } from 'node:util'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { repoGitHubSlug } from '../../github/raw-url.mts'
import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { readMemberRepoFile } from '../../release/member-probe.mts'
import { resolveNpmPublishContext } from './publish-context.mts'
import type { NpmPublishContext } from './publish-context.mts'
import { resolveNpmWorkspaceLayout } from './workspace.mts'

function publishRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function packagePublishContext(name: unknown): NpmPublishContext {
  if (typeof name !== 'string' || !/^(?:@[^/\s]+\/)?[^/\s]+$/u.test(name)) {
    throw new Error(
      'Publish package is invalid. Where: remote release manifest. Saw no valid name; wanted an npm package name. Fix: correct the target manifest.',
    )
  }
  return resolveNpmPublishContext({ versionSource: { name } })
}

function redirectedManifestPath(directory: unknown): string | undefined {
  if (typeof directory !== 'string' || directory.length === 0) {
    return undefined
  }
  const normalized = normalizePath(directory)
  if (
    normalized.startsWith('/') ||
    normalized.split('/').includes('..') ||
    !/^[a-z0-9@._/-]+$/iu.test(normalized)
  ) {
    return undefined
  }
  return path.posix.join(normalized, 'package.json')
}

type ReadPublishFile = (file: string) => ReturnType<typeof readMemberRepoFile>

async function remoteWorkspacePublishContext(
  repository: string,
  readFile: ReadPublishFile,
): Promise<NpmPublishContext> {
  const configured = await readFile('.config/repo/keel.json')
  if (configured.status === 'error') {
    throw new Error(
      `Publish context cannot be read. Where: ${repository}. Saw an unreadable release configuration; wanted verified package metadata. Fix: verify repository access and retry.`,
    )
  }
  if (configured.status === 'found' && configured.text !== undefined) {
    const release = publishRecord(
      publishRecord(JSON.parse(configured.text))['release'],
    )
    const packages = release['publishedPackages']
    if (Array.isArray(packages) && packages.length > 0) {
      const contexts = packages.map(packagePublishContext)
      const context = contexts[0]!
      if (contexts.some(entry => entry.taskName !== context.taskName)) {
        throw new Error(
          `Publish context is ambiguous. Where: ${repository} release.publishedPackages. Saw different package names; wanted one publish task name. Fix: dispatch from the target checkout to resolve its main package.`,
        )
      }
      return context
    }
  }
  throw new Error(
    `Publish context cannot be resolved. Where: ${repository}/package.json. Saw no publishable subject; wanted declared publishedPackages or a public manifest. Fix: correct the release metadata or dispatch from its checkout.`,
  )
}

async function remoteManifestPublishContext(
  repository: string,
  readFile: ReadPublishFile,
): Promise<NpmPublishContext> {
  let manifestPath = 'package.json'
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const read = await readFile(manifestPath)
    if (read.status !== 'found' || read.text === undefined) {
      break
    }
    const manifest = publishRecord(JSON.parse(read.text))
    const directory = publishRecord(manifest['publishConfig'])['directory']
    if (attempt === 0 && directory !== undefined) {
      const redirected = redirectedManifestPath(directory)
      if (redirected === undefined) {
        break
      }
      manifestPath = redirected
      continue
    }
    if (manifest['private'] !== true) {
      return packagePublishContext(manifest['name'])
    }
    if (attempt === 0) {
      return remoteWorkspacePublishContext(repository, readFile)
    }
    break
  }
  throw new Error(
    `Publish context cannot be resolved. Where: ${repository}/${manifestPath}. Saw no publishable subject; wanted a public manifest. Fix: correct the release metadata or dispatch from its checkout.`,
  )
}

export async function resolveNpmDispatchPublishContext(
  config: {
    cwd: string
    repository?: string | undefined
    revision?: string | undefined
  },
  options?:
    | {
        currentRepository?: typeof repoGitHubSlug | undefined
        readRemote?: typeof readMemberRepoFile | undefined
        resolveLayout?: typeof resolveNpmWorkspaceLayout | undefined
      }
    | undefined,
): Promise<NpmPublishContext> {
  const deps = { __proto__: null, ...options }
  const repository =
    config.repository ??
    (config.revision
      ? (deps.currentRepository ?? repoGitHubSlug)(config.cwd)
      : undefined)
  if (config.revision && repository === undefined) {
    throw new Error(
      'Publish repository cannot be resolved. Where: selected ref. Saw no repository origin; wanted owner/name. Fix: restore origin or pass --repo.',
    )
  }
  if (
    repository === undefined ||
    (!config.revision &&
      repository.toLowerCase() ===
        (deps.currentRepository ?? repoGitHubSlug)(config.cwd)?.toLowerCase())
  ) {
    return resolveNpmPublishContext(
      (deps.resolveLayout ?? resolveNpmWorkspaceLayout)(config.cwd),
    )
  }
  if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu.test(repository)) {
    throw new Error(
      'Publish repository is invalid. Where: --repo. Saw an invalid identifier; wanted owner/name. Fix: provide the full GitHub repository name.',
    )
  }
  const { 0: owner, 1: name } = repository.split('/')
  const readRemote = deps.readRemote ?? readMemberRepoFile
  const member = { owner: owner!, name: name! }
  const revision = config.revision ? { revision: config.revision } : undefined
  return remoteManifestPublishContext(repository, file =>
    readRemote(member, file, revision),
  )
}

export function assertNpmPublishTaskName(
  taskName: string,
  context: NpmPublishContext,
): void {
  if (taskName !== context.taskName) {
    throw new Error(
      `Publish task name is invalid. Where: workflow input. Saw ${taskName || 'no name'}; wanted ${context.taskName}. Fix: run publish:npm to coordinate staging, approval, and release.`,
    )
  }
}

export async function main(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: { name: { type: 'string' }, package: { type: 'string' } },
    strict: true,
  })
  const layout = resolveNpmWorkspaceLayout(REPO_ROOT)
  if (
    values.package !== undefined &&
    values.package !== layout.versionSource.name &&
    !layout.packages.some(entry => entry.name === values.package)
  ) {
    throw new Error(
      'Publish package is outside this repository. Where: --package. Saw an unknown name; wanted a published package. Fix: use the staged package from this repository.',
    )
  }
  const context =
    values.package === undefined
      ? resolveNpmPublishContext(layout)
      : packagePublishContext(values.package)
  assertNpmPublishTaskName(values.name ?? '', context)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'validates the package publish workflow display name',
  help: 'Usage: node scripts/vowen/registry/npm/publish-dispatch-context.mts --name <name> [--package <name>]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
