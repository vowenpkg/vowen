import { existsSync, realpathSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

function ownedTemporaryPath(file: string): string {
  const resolved = existsSync(file) ? realpathSync(file) : path.resolve(file)
  const temporary = existsSync(file)
    ? realpathSync(os.tmpdir())
    : path.resolve(os.tmpdir())
  const relative = path.relative(temporary, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(
      'Test cleanup must remain inside an owned temporary directory',
    )
  }
  return resolved
}
export async function safeDelete(file: string): Promise<void> {
  await rm(ownedTemporaryPath(file), { recursive: true, force: true })
}
export function safeDeleteSync(file: string): void {
  rmSync(ownedTemporaryPath(file), { recursive: true, force: true })
}
