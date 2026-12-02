import { parsePurlString } from '../../../../../packages/purl/src/package-url.mts'

export interface PackageUrl {
  readonly type: string
  readonly name: string
  readonly namespace?: string
  readonly version?: string
}

export class PackageUrlUnavailableError extends Error {
  constructor() {
    super(
      'PURL parsing is unavailable: this checkout contains only an external re-export, not the supported parser implementation.',
    )
    this.name = 'PackageUrlUnavailableError'
  }
}

/**
 * Parse a Package URL using Vowen's built-in `@vowen/purl` parser.
 */
export function parsePackageUrl(value: string): PackageUrl {
  const parsed = parsePurlString(value)
  return {
    type: parsed.type,
    name: parsed.name,
    ...(parsed.namespace !== undefined ? { namespace: parsed.namespace } : {}),
    ...(parsed.version !== undefined ? { version: parsed.version } : {}),
  }
}
