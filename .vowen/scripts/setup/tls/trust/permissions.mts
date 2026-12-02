import process from 'node:process'

export function hasPrivateTlsPermissions(
  mode: number,
  platform = process.platform,
): boolean {
  return platform === 'win32' || (mode & 0o077) === 0
}
