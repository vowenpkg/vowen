export declare function installPurlGuardRuntimeSync(
  repoRoot?: string,
  runtimeRoot?: string,
  windows?: boolean,
  options?: {
    spawnSync?: (
      command: string,
      args: string[],
      options: {
        cwd: string
        encoding: 'utf8'
        stdio: 'ignore'
        windowsHide: boolean
      },
    ) => { status: number | null; error?: Error }
  },
): string

export declare function pnpmProxyShimLines(options: {
  real: string
  proxy: string
  version: string
  windows?: boolean
}): string[]

export declare function pnpmPinLines(
  real: string,
  version: string,
  windows: boolean,
): string[]

export declare function refreshPnpmShim(
  real: string,
  options?: {
    repoRoot?: string
    runtimeRoot?: string
    shimDir?: string
    shimPath?: string
    node?: string
    windows?: boolean
    pnpmVersion?: string
    installRuntime?: (
      repoRoot: string,
      runtimeRoot: string,
      windows: boolean,
    ) => string
  },
): string

export declare function purlGuardSetupPath(): string
