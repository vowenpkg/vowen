// Normalize existing temporary fixture paths independently of the Git subject.
import { realpathSync } from 'node:fs'
export function readRealPath(filename: string): string | undefined {
  try {
    return realpathSync(filename)
  } catch {
    return undefined
  }
}
