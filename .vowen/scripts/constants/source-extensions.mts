/*
 * @file The JS/TS source extensions vowen gates scan.
 *
 *   One list, imported. Two checks each declared their own copy under a
 *   different name, which is how a copy drifts: one gains an extension and the
 *   other keeps shipping the old set, so a file is read by one gate and
 *   invisible to the other with nothing reporting the gap.
 */

export const SOURCE_EXTENSIONS: readonly string[] = [
  '.mts',
  '.ts',
  '.mjs',
  '.js',
]

export const SCRIPT_SOURCE_EXTENSIONS: readonly string[] = [
  ...SOURCE_EXTENSIONS,
  '.cjs',
  '.cts',
]

/**
 * Whether `filePath` ends in one of them. Callers normalize separators first;
 * this only reads the suffix.
 */
export function hasSourceExtension(filePath: string): boolean {
  for (let i = 0, { length } = SOURCE_EXTENSIONS; i < length; i += 1) {
    if (filePath.endsWith(SOURCE_EXTENSIONS[i]!)) {
      return true
    }
  }
  return false
}
