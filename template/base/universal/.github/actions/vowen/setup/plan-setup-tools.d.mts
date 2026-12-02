/*
 * @file Hand-authored declarations for plan-setup-tools.mjs — the decision
 *   core stays plain .mjs because the vowen setup action runs it on the
 *   runner's system Node before any install exists, so the typed test surface
 *   is declared here.
 */

export interface ToolsProbe {
  (toolsFile: string, keys: readonly string[]): boolean
}

export declare function toolsNamespace(hasToolsKey: boolean): string

export declare function planChecksumsEnvExports(options: {
  extendedEnv: string
  toolsDest: string
}): string[]
export declare function planPnpmEnvExports(options: {
  asset: string
  extendedEnv: string
  integrity: string
  platform: string
  pnpmBin: string
  pnpmDir: string
  version: string
}): string[]
