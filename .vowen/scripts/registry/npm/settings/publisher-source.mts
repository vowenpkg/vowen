import { readFileSync } from 'node:fs'
import path from 'node:path'

import { repositoryContainsTarget } from '../../../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'
import { repoGitHubSlug } from '../../../github/raw-url.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { sharedConfigRepoVowenJsonPath } from '../../../paths/util.mts'
import { readMemberRepoFile } from '../../../release/member-probe.mts'

export function publisherNapiPlatforms(config: unknown): readonly string[] {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError(
      'Publisher configuration is invalid. Where: vowen.json. Saw a non-object value, wanted repository configuration. Fix: restore the published configuration.',
    )
  }
  if (!('napi' in config)) {
    return []
  }
  const napi = config.napi
  if (
    napi === null ||
    typeof napi !== 'object' ||
    !('platforms' in napi) ||
    !Array.isArray(napi.platforms) ||
    !napi.platforms.every(
      (value: unknown) => typeof value === 'string' && value.length > 0,
    )
  ) {
    throw new TypeError(
      'NAPI publisher configuration is invalid. Where: napi.platforms. Saw missing or invalid platforms, wanted an array of platform names. Fix: correct the repository configuration before changing publishers.',
    )
  }
  return napi.platforms as string[]
}

export function currentPublisherRepository(
  repoRoot: string,
): string | undefined {
  const manifest = path.join(repoRoot, 'package.json')
  if (!repositoryContainsTarget(repoRoot, manifest)) {
    throw new TypeError(
      'Publisher repository cannot be read. Where: package.json. Saw an external or unresolved target, wanted a contained manifest. Fix: restore the repository manifest.',
    )
  }
  return repoGitHubSlug(repoRoot)
}

export async function readPublisherNapiPlatforms(
  repository: string,
  options: {
    repoRoot?: string | undefined
    readRemote?: typeof readMemberRepoFile | undefined
  } = {},
): Promise<readonly string[]> {
  if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu.test(repository)) {
    throw new TypeError(
      'Publisher repository is invalid. Where: repository identifier. Saw an invalid identifier, wanted owner/name. Fix: provide the full GitHub repository name.',
    )
  }
  const repoRoot = options.repoRoot ?? REPO_ROOT
  let text: string
  if (currentPublisherRepository(repoRoot) === repository) {
    const file = sharedConfigRepoVowenJsonPath(repoRoot)
    if (!repositoryContainsTarget(repoRoot, file)) {
      throw new TypeError(
        'Publisher configuration cannot be read. Where: vowen.json. Saw an external or unresolved target, wanted contained configuration. Fix: restore the repository configuration.',
      )
    }
    text = readFileSync(file, 'utf8')
  } else {
    const { 0: owner, 1: name } = repository.split('/')
    const result = await (options.readRemote ?? readMemberRepoFile)(
      { owner: owner!, name: name! },
      '.config/repo/vowen.json',
    )
    if (result.status !== 'found' || result.text === undefined) {
      throw new TypeError(
        `Publisher configuration cannot be read. Where: ${repository}/.config/repo/vowen.json. Saw ${result.status}, wanted published configuration. Fix: verify repository access and publish its configuration before changing publishers.`,
      )
    }
    text = result.text
  }
  return publisherNapiPlatforms(JSON.parse(text))
}
