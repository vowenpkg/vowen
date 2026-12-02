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
 * The parser implementation is not present in this checkout. PURL fields
 * determine package identity and version, so callers must fail closed rather
 * than use an ad-hoc parser.
 */
export function parsePackageUrl(_value: string): PackageUrl {
  throw new PackageUrlUnavailableError()
}
