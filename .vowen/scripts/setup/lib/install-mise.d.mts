export interface MiseInstallPlan {
  readonly asset: string
  readonly binary: string
  readonly destination: string
  readonly integrity: string
  readonly url: string
  readonly version: string
}

export type MiseCatalogReader = (...keys: string[]) => string | undefined

export declare function vowenMinimumReleaseAgeMinutes(
  readFile?: (path: string, encoding: 'utf8') => string,
): number
export declare function installMise(platform: string): string
export declare function miseInstallPlan(
  platform: string,
  read?: MiseCatalogReader,
): MiseInstallPlan
export declare function misePolicyEnvironment(
  read?: MiseCatalogReader,
  readMinimumReleaseAge?: () => number,
): Readonly<Record<string, string>>
