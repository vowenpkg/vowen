export declare function pnpmArchivePath(
  cacheDir: string,
  asset: string,
  integrity: string,
): string
export declare function pnpmExtractionCommand(
  asset: string,
  options: { directory: string; platform?: string | undefined },
): { command: string; args: string[]; env?: NodeJS.ProcessEnv | undefined }
export declare function installCachedPnpm(options: {
  activation?: { directory: string; version: string } | undefined
  asset: string
  cacheDir: string
  integrity: string
  installer: string
  offline?: boolean | undefined
  url: string
}): string
