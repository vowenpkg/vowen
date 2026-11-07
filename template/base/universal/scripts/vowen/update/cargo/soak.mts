import { httpText } from '@fleet/lib-stable/http-request'

export interface CargoVersionSoakConfig {
  readonly packageName: string
  readonly version: string
  readonly soakDays: number
  readonly now?: number | undefined
}

export function cargoVersionMeetsSoak(
  value: unknown,
  config: CargoVersionSoakConfig,
): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }
  const entry = Reflect.get(value, 'version')
  if (!entry || typeof entry !== 'object') {
    return false
  }
  const createdAt = Reflect.get(entry, 'created_at')
  const published = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN
  const now = config.now ?? Date.now()
  return (
    Reflect.get(entry, 'crate') === config.packageName &&
    Reflect.get(entry, 'num') === config.version &&
    Reflect.get(entry, 'yanked') === false &&
    Number.isSafeInteger(config.soakDays) &&
    config.soakDays > 0 &&
    Number.isFinite(published) &&
    Number.isFinite(now) &&
    published <= now - config.soakDays * 86_400_000
  )
}

export async function assertCargoVersionSoaked(
  config: CargoVersionSoakConfig,
): Promise<void> {
  const body = await httpText(
    'https://crates.io/api/v1/crates/' +
      encodeURIComponent(config.packageName) +
      '/' +
      encodeURIComponent(config.version),
    {
      headers: {
        'user-agent':
          'keel-update (github.com/example-org/vowen)',
      },
      timeout: 20_000,
    },
  )
  if (!cargoVersionMeetsSoak(JSON.parse(body), config)) {
    throw new Error(
      'Cargo version is not eligible. Where: targeted update. Saw an unverified, yanked, or recent version; wanted the configured soak age. Fix: select a published version that clears the soak window.',
    )
  }
}
