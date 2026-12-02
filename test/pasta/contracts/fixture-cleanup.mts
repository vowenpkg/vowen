// Cleanup for upstream test fixtures; this is not a replacement library subject.
import { rm } from 'node:fs/promises'
import { realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function checkTemporaryDirectory(directory: string): void {
  const fullPath = path.resolve(directory)
  const canonicalPath = path.join(
    realpathSync(path.dirname(fullPath)),
    path.basename(fullPath),
  )
  const relative = path.relative(realpathSync(os.tmpdir()), canonicalPath)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      'Test cleanup requires a directory within the temporary directory',
    )
  }
}

export async function safeDelete(directory: string): Promise<void> {
  checkTemporaryDirectory(directory)
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}

export function safeDeleteSync(directory: string): void {
  checkTemporaryDirectory(directory)
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
}
