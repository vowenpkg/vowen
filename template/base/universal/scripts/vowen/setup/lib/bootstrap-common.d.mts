/*
 * @file Hand-authored declarations for bootstrap-common.mjs — the dep-0
 *   bootstrap helper stays plain .mjs, it runs before any install, so the
 *   typed test surface is declared here.
 */

export declare function resolveReal(
  cmd: string,
  options?: {
    readonly path?: string | undefined
    readonly excludePath?: string | undefined
  },
): string | undefined
export declare function rackedBinFor(cmd: string): string
export declare function isFirewallShim(filePath: string): boolean
export declare function rustupProxyFor(cmd: string): string
export declare function sfwFlavorFor(enterprise: boolean): 'enterprise' | 'free'
export declare function sfwRackDirName(version: string, flavor: string): string
export declare const BIN_DIR: string
export declare const RACK_DIR: string
export declare const WORKSPACE_FILE: string
export declare function detectPlatform(): string
export declare function installTool(
  url: string,
  integrity: string,
  destDir: string,
  binName?: string,
): boolean
export declare function jq(...keys: string[]): string | undefined
export declare function log(msg: string): void
export declare function warn(msg: string): void
export declare function writeShim(
  binDir: string,
  name: string,
  config: {
    readonly env?: Record<string, string> | undefined
    readonly exec?: string | undefined
    readonly node?: string | undefined
  },
): string
