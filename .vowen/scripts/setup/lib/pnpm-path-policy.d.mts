export interface ManagedPnpmProbe {
  file: string
  args: string[]
  shell: boolean
  timeout: 5000
}

export function planManagedPnpmProbes(
  platform: NodeJS.Platform,
  rackDir: string,
  binDir: string,
): [ManagedPnpmProbe, ManagedPnpmProbe]

export function managedZshStartupContent(file: string, current: string): string
