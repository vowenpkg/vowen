import runnerImagePolicy from '../../../template/base/universal/.github/actions/vowen/_shared/runner-images.json' with { type: 'json' }

export const RUNNER_IMAGE_POLICY = runnerImagePolicy as RunnerImagePolicy

export function hostedRunnerLabel(role: RunnerImageRoleName): string {
  const image = RUNNER_IMAGE_POLICY.roles[role]
  if (!image) {
    throw new Error(`Unknown hosted runner role: ${role}`)
  }
  return image.label
}

export interface RunnerImageRole {
  os: string
  architecture: string
  variant: string
  label: string
  channel: string
  release: string
  publishedAt: string
  aliases: string[]
  previousLabels?: string[] | undefined
}

export type RunnerImageRoleName = 'linux-x64' | 'macos-arm64' | 'windows-x64'

export interface RunnerImageLocation {
  file: string
  path: Array<string | number>
  role: RunnerImageRoleName
}

export interface RunnerImagePolicy {
  schemaVersion: number
  roles: Partial<Record<RunnerImageRoleName, RunnerImageRole>>
  locations: RunnerImageLocation[]
}

export interface AdvertisedRunnerImage {
  architecture: string
  channel: string
  label: string
  os: string
  variant: string
  version: number
}

export interface RunnerImageRelease {
  tag_name: string
  published_at: string
  draft: boolean
  prerelease: boolean
}

export function parseAdvertisedRunnerImages(
  readme: string,
): AdvertisedRunnerImage[] {
  const images: AdvertisedRunnerImage[] = []
  const lines = readme.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index++) {
    const line = lines[index]!
    if (
      !line.startsWith('|') ||
      /\b(?:beta|deprecated|preview)\b/i.test(line)
    ) {
      continue
    }
    const columns = line.split('|')
    const architecture = columns[2]?.trim()
    if (architecture !== 'arm64' && architecture !== 'x64') {
      continue
    }
    const channel = columns[1]?.match(/raw%2F([a-z0-9-]+)\.json/u)?.[1]
    if (!channel) {
      throw new Error(
        'Runner metadata is incomplete. Where: advertised image row. Saw no release channel; wanted an image badge channel. Fix: review the upstream table parser.',
      )
    }
    // Capture a backtick-wrapped OS label, numeric version, and variant suffix.
    const labelPattern = /`((macos|ubuntu|windows)-(\d+(?:\.\d+)?)([^`]*))`/gu
    for (const match of columns[3]?.matchAll(labelPattern) ?? []) {
      images.push({
        architecture,
        channel,
        label: match[1]!,
        os: match[2]!,
        variant: match[4]!,
        version: Number(match[3]),
      })
    }
  }
  if (!images.length) {
    throw new Error(
      'Runner metadata is empty. Where: runner-images README. Saw no advertised images; wanted stable hosted labels. Fix: review upstream metadata before updating.',
    )
  }
  return images
}

export function parseRunnerImageReleases(value: unknown): RunnerImageRelease[] {
  if (!Array.isArray(value)) {
    throw new Error(
      'Runner release metadata is invalid. Where: GitHub releases. Saw a non-array; wanted release records. Fix: retry the verified API response.',
    )
  }
  return value.map(entry => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.tag_name !== 'string' ||
      typeof entry.published_at !== 'string' ||
      typeof entry.draft !== 'boolean' ||
      typeof entry.prerelease !== 'boolean' ||
      !Number.isFinite(Date.parse(entry.published_at))
    ) {
      throw new Error(
        'Runner release metadata is invalid. Where: GitHub releases. Saw an incomplete record; wanted tag, publication date, and release status. Fix: inspect the API response before retrying.',
      )
    }
    return entry as RunnerImageRelease
  })
}

export function planRunnerImagePolicy(config: {
  policy: RunnerImagePolicy
  readme: string
  releases: readonly RunnerImageRelease[]
  now: number
  soakDays: number
}): { policy: RunnerImagePolicy; skipped: string[] } {
  const images = parseAdvertisedRunnerImages(config.readme)
  const policy = JSON.parse(JSON.stringify(config.policy)) as RunnerImagePolicy
  const skipped: string[] = []
  for (const [name, role] of Object.entries(policy.roles)) {
    // Capture the complete OS identity, numeric version, and optional variant.
    const identityPattern = /^(macos|ubuntu|windows)-(\d+(?:\.\d+)?)(.*)$/u
    const current = role.label.match(identityPattern)
    if (!current || current[1] !== role.os || current[3] !== role.variant) {
      throw new Error(
        `Runner pin has an invalid identity. Where: ${name}. Saw ${role.label}; wanted the declared OS and variant. Fix: repair the canonical runner policy.`,
      )
    }
    const candidates = images
      .filter(
        image =>
          image.os === role.os &&
          image.architecture === role.architecture &&
          image.variant === role.variant &&
          image.version >= Number(current[2]),
      )
      .toSorted((left, right) => right.version - left.version)
    let selected:
      | { image: AdvertisedRunnerImage; release: RunnerImageRelease }
      | undefined
    for (let index = 0, { length } = candidates; index < length; index++) {
      const image = candidates[index]!
      const release = config.releases
        .filter(
          entry =>
            !entry.draft &&
            !entry.prerelease &&
            entry.tag_name.startsWith(`${image.channel}/`) &&
            config.now - Date.parse(entry.published_at) >=
              config.soakDays * 86_400_000,
        )
        .toSorted(
          (left, right) =>
            Date.parse(right.published_at) - Date.parse(left.published_at),
        )[0]
      if (release) {
        selected = { image, release }
        break
      }
    }
    if (!selected) {
      if (role.architecture === 'arm64') {
        skipped.push(
          `${name}: no independently verified soaked ARM release; preserving ${role.label}`,
        )
        continue
      }
      throw new Error(
        `Runner pin cannot be verified. Where: ${name}. Saw no stable soaked ${role.os} release; wanted dated release evidence. Fix: wait for the release or repair upstream metadata.`,
      )
    }
    if (role.label !== selected.image.label) {
      role.previousLabels = [
        ...new Set([...(role.previousLabels ?? []), role.label]),
      ]
    }
    Object.assign(role, {
      label: selected.image.label,
      channel: selected.image.channel,
      release: selected.release.tag_name,
      publishedAt: selected.release.published_at,
    })
  }
  return { policy, skipped }
}
