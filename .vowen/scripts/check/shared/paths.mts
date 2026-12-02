export { normalizePath } from '../../paths/normalize.mts'

export function isPathSeparator(code: number): boolean {
  return code === 47 || code === 92
}
