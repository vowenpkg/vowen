export interface ManagedPnpmEnvironment {
  PATH?: string | undefined
  SHELL?: string | undefined
  ZDOTDIR?: string | undefined
  [key: string]: string | undefined
}

export interface ManagedPnpmOptions {
  binDir?: string | undefined
  ci?: boolean | undefined
  environment?: ManagedPnpmEnvironment | undefined
  home?: string | undefined
  manifest?: string | undefined
  platform?: NodeJS.Platform | undefined
  rackDir?: string | undefined
}

export function prioritizeManagedBin(
  currentPath: string,
  options?: { binDir?: string | undefined },
): string
export function activateManagedPnpm(
  options?: ManagedPnpmOptions,
): { binDir: string; version: string } | undefined
export function verifyManagedPnpm(
  config: ManagedPnpmOptions,
  platform: NodeJS.Platform,
  environment: ManagedPnpmEnvironment,
  binDir: string,
): string
export function readCanonicalPin(manifest: string): string
export function probePnpmVersion(
  probe: {
    file: string
    args: string[]
    shell: boolean
    timeout: number
  },
  environment: ManagedPnpmEnvironment,
): string | undefined
export function persistZshActivation(
  config: ManagedPnpmOptions,
  environment: ManagedPnpmEnvironment,
): void
export function recoverableError(message: string): Error & { code: string }
