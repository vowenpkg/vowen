import { readFileSync } from 'node:fs'
import type { PathLike } from 'node:fs'

export function safeReadFileSync(filePath: PathLike): string | undefined {
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return undefined
  }
}
