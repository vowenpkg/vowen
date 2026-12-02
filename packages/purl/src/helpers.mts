/**
 * @file Ecosystem specifier parsers, Git-to-PURL conversion, and repository /
 *   download URL conversion helpers for `@vowen/purl`.
 */

import { PackageURL } from './package-url.mts'
import { PURL_TYPE } from './types.mts'

export interface NpmSpecifierParts {
  readonly namespace: string | undefined
  readonly name: string
  readonly version: string | undefined
}

export interface PurlPackageNameParts {
  readonly namespace: string | undefined
  readonly name: string
}

export interface GitDepLike {
  readonly url: string
  readonly ref?: string | undefined
  readonly commit?: string | undefined
}

export function splitPurlPackageName(fullName: string): PurlPackageNameParts {
  const trimmed = fullName.trim()
  const slashIdx = trimmed.lastIndexOf('/')
  if (slashIdx <= 0) {
    return { namespace: undefined, name: trimmed }
  }
  return {
    namespace: trimmed.slice(0, slashIdx),
    name: trimmed.slice(slashIdx + 1),
  }
}

export function parseNpmSpecifier(specifier: string): NpmSpecifierParts {
  const trimmed = specifier.trim()
  if (trimmed.startsWith('@')) {
    const slash = trimmed.indexOf('/')
    if (slash === -1) {
      return { namespace: undefined, name: trimmed, version: undefined }
    }
    const atVer = trimmed.indexOf('@', slash + 1)
    if (atVer === -1) {
      return {
        namespace: trimmed.slice(0, slash),
        name: trimmed.slice(slash + 1),
        version: undefined,
      }
    }
    return {
      namespace: trimmed.slice(0, slash),
      name: trimmed.slice(slash + 1, atVer),
      version: trimmed.slice(atVer + 1) || undefined,
    }
  }
  const atVer = trimmed.indexOf('@')
  if (atVer === -1) {
    return { namespace: undefined, name: trimmed, version: undefined }
  }
  return {
    namespace: undefined,
    name: trimmed.slice(0, atVer),
    version: trimmed.slice(atVer + 1) || undefined,
  }
}

const GIT_HOST_RE =
  /^(?:git\+)?(?:https?:\/\/|ssh:\/\/git@|git:\/\/|git@)([^/:]+)[:/]([^/]+)\/([^/#?]+?)(?:\.git)?(?:[#?].*)?$/iu

export function ownerRepoFromGitUrl(
  rawUrl: string,
): { host: string; owner: string; repo: string } | undefined {
  const trimmed = rawUrl.trim()
  const match = GIT_HOST_RE.exec(trimmed)
  if (!match?.[1] || !match[2] || !match[3]) {
    return undefined
  }
  return {
    host: match[1].toLowerCase(),
    owner: match[2],
    repo: match[3],
  }
}

export function gitDepToPurl(dep: GitDepLike | string): PackageURL | undefined {
  const rawUrl = typeof dep === 'string' ? dep : dep.url
  const hashIdx = rawUrl.indexOf('#')
  const urlRef = hashIdx !== -1 ? rawUrl.slice(hashIdx + 1) : undefined
  const version =
    typeof dep === 'string' ? urlRef : (dep.commit ?? dep.ref ?? urlRef)
  const parsed = ownerRepoFromGitUrl(rawUrl)
  if (!parsed) {
    return undefined
  }
  if (parsed.host === 'github.com') {
    return PackageURL.fromGithub(parsed.owner, parsed.repo, version)
  }
  if (parsed.host === 'bitbucket.org') {
    return new PackageURL(
      PURL_TYPE.BITBUCKET,
      parsed.owner,
      parsed.repo,
      version,
    )
  }
  return new PackageURL(
    PURL_TYPE.GENERIC,
    `${parsed.host}/${parsed.owner}`,
    parsed.repo,
    version,
    { vcs_url: rawUrl },
  )
}

export function isResolvableVersion(version: string | undefined): boolean {
  if (!version) {
    return false
  }
  const trimmed = version.trim()
  if (
    !trimmed ||
    trimmed === '*' ||
    trimmed === 'latest' ||
    trimmed.startsWith('workspace:') ||
    trimmed.startsWith('catalog:') ||
    trimmed.startsWith('file:') ||
    trimmed.startsWith('link:') ||
    trimmed.startsWith('portal:')
  ) {
    return false
  }
  return true
}

type RepoUrlBuilder = (purl: PackageURL, fullName: string) => string | undefined

const REPO_URL_BUILDERS: Readonly<Record<string, RepoUrlBuilder>> = {
  [PURL_TYPE.NPM]: (p, full) =>
    `https://www.npmjs.com/package/${full}${p.version ? `/v/${p.version}` : ''}`,
  [PURL_TYPE.CARGO]: p =>
    `https://crates.io/crates/${p.name}${p.version ? `/${p.version}` : ''}`,
  [PURL_TYPE.PYPI]: p =>
    `https://pypi.org/project/${p.name}${p.version ? `/${p.version}/` : '/'}`,
  [PURL_TYPE.GOLANG]: (p, full) =>
    `https://pkg.go.dev/${full}${p.version ? `@${p.version}` : ''}`,
  [PURL_TYPE.MAVEN]: p =>
    p.namespace
      ? `https://central.sonatype.com/artifact/${p.namespace}/${p.name}${p.version ? `/${p.version}` : ''}`
      : undefined,
  [PURL_TYPE.NUGET]: p =>
    `https://www.nuget.org/packages/${p.name}${p.version ? `/${p.version}` : ''}`,
  [PURL_TYPE.GEM]: p =>
    `https://rubygems.org/gems/${p.name}${p.version ? `/versions/${p.version}` : ''}`,
  [PURL_TYPE.COMPOSER]: (_p, full) => `https://packagist.org/packages/${full}`,
  [PURL_TYPE.GITHUB]: (p, full) =>
    `https://github.com/${full}${p.version ? `/tree/${p.version}` : ''}`,
  [PURL_TYPE.BITBUCKET]: (_p, full) => `https://bitbucket.org/${full}`,
  [PURL_TYPE.HEX]: p =>
    `https://hex.pm/packages/${p.name}${p.version ? `/${p.version}` : ''}`,
  [PURL_TYPE.PUB]: p =>
    `https://pub.dev/packages/${p.name}${p.version ? `/versions/${p.version}` : ''}`,
}

export const UrlConverter = {
  toRepositoryUrl(purl: PackageURL): string | undefined {
    const fullName = purl.namespace
      ? `${purl.namespace}/${purl.name}`
      : purl.name
    const builder = REPO_URL_BUILDERS[purl.type]
    return builder
      ? builder(purl, fullName)
      : purl.qualifiers?.['repository_url']
  },

  toDownloadUrl(purl: PackageURL): string | undefined {
    if (purl.qualifiers?.['download_url']) {
      return purl.qualifiers['download_url']
    }
    if (!purl.version) {
      return undefined
    }
    switch (purl.type) {
      case PURL_TYPE.NPM: {
        const fullName = purl.namespace
          ? `${purl.namespace}/${purl.name}`
          : purl.name
        return `https://registry.npmjs.org/${fullName}/-/${purl.name}-${purl.version}.tgz`
      }
      case PURL_TYPE.CARGO:
        return `https://crates.io/api/v1/crates/${purl.name}/${purl.version}/download`
      case PURL_TYPE.GEM:
        return `https://rubygems.org/downloads/${purl.name}-${purl.version}.gem`
      case PURL_TYPE.NUGET: {
        const lower = purl.name.toLowerCase()
        const ver = purl.version.toLowerCase()
        return `https://api.nuget.org/v3-flatcontainer/${lower}/${ver}/${lower}.${ver}.nupkg`
      }
      case PURL_TYPE.MAVEN: {
        if (!purl.namespace) {
          return undefined
        }
        const groupPath = purl.namespace.replace(/\./gu, '/')
        const ext = purl.qualifiers?.['type'] ?? 'jar'
        return `https://repo1.maven.org/maven2/${groupPath}/${purl.name}/${purl.version}/${purl.name}-${purl.version}.${ext}`
      }
      default:
        return undefined
    }
  },
} as const
