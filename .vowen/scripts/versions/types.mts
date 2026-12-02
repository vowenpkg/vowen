export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: ReadonlyArray<string | number>
  build: readonly string[]
}
