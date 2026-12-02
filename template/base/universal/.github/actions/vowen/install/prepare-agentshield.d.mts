export interface AgentShieldPin {
  integrity: string
  version: string
}

export interface AgentShieldCatalog {
  tools?: {
    agentshield?: {
      integrity?: unknown
      origin?: unknown
      purl?: unknown
      version?: unknown
    }
  }
}

export interface NpmCommandResult {
  error?: Error | undefined
  status: number | null
  stderr: string | Buffer
  stdout: string | Buffer
}

export declare function resolveAgentShieldPin(
  catalog: AgentShieldCatalog,
): AgentShieldPin

export declare function agentShieldIntegrityMatches(
  bytes: Uint8Array,
  integrity: string,
): boolean

export declare function verifyNpmInstallerFloor(options?: {
  run?: ((args: string[]) => NpmCommandResult) | undefined
}): boolean

export declare function prepareAgentShieldPackage(options: {
  catalog: AgentShieldCatalog
  cacheRoot?: string | undefined
  pack?: ((spec: string, destination: string) => string) | undefined
}): { integrity: string; tarball: string; version: string }
