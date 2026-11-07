/*
 * @file Hand-authored declarations for tools-sfw.mjs — the dep-0
 *   bootstrap script stays plain .mjs, it runs before any install, so the
 *   typed test surface is declared here.
 */

export interface KeelCredentialLauncher {
  bridge: string
  node: string
}

export declare function installKeelCredentialBridge(options?: {
  binDir?: string
  source?: string
}): KeelCredentialLauncher

export declare function installTlsTrustInputsHelper(options?: {
  binDir?: string
  source?: string
}): string

export declare function sentinelVarFor(cmd: string): string
export declare function posixRealShimLines(
  cmd: string,
  sfwBin: string,
  real: string,
  credentials?: KeelCredentialLauncher,
): string[]
export declare function windowsRealShimLines(
  cmd: string,
  sfwBin: string,
  real: string,
  credentials?: KeelCredentialLauncher,
): string[]

export declare function refreshPnpmShim(real: string, options?: { windows?: boolean; shimDir?: string; shimPath?: string }): string | undefined
