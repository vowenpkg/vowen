import { isValidVersion } from '@fleet/lib-stable/versions/parse'

export function isValidNpmReleaseTarget(
  releaseAs: string | undefined,
): boolean {
  return (
    releaseAs === undefined ||
    releaseAs === 'patch' ||
    releaseAs === 'minor' ||
    (/^\d+\.\d+\.\d+$/.test(releaseAs) && isValidVersion(releaseAs)) ||
    npmCandidateChannel(releaseAs) !== undefined
  )
}

export function npmCandidateChannel(
  version: string,
): 'beta' | 'rc' | undefined {
  // Require canonical numeric components and a numbered beta/rc suffix.
  const match =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-(beta|rc)\.(?:0|[1-9]\d*)$/u.exec(
      version,
    )
  if (!match || !isValidVersion(version)) {
    return undefined
  }
  return match[1] === 'beta' ? 'beta' : 'rc'
}

export function isNpmCandidateChannelAllowed(
  version: string,
  distTag: string,
): boolean {
  const channel = npmCandidateChannel(version)
  return channel === undefined || distTag === 'next' || distTag === channel
}
