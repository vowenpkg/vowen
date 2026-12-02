import path from 'node:path'

export function resolveWindowsLocalAppDataPath(home: string): string {
  return path.join(home, 'AppData', 'Local')
}

export function resolvePnpmUserConfigPath(
  platform: string,
  home: string,
  options?: { configHome?: string | undefined } | undefined,
): string {
  const config = { __proto__: null, ...options }
  const base =
    config.configHome ||
    (platform === 'darwin'
      ? path.join(home, 'Library', 'Preferences')
      : platform === 'win32'
        ? resolveWindowsLocalAppDataPath(home)
        : path.join(home, '.config'))
  return path.join(base, 'pnpm', 'config.yaml')
}
