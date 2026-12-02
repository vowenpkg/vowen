import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

export interface FindUpPackageJsonOptions {
  names?: readonly string[] | undefined
  stopAt?: string | undefined
}

/**
 * Find the nearest package marker while walking upward from an import.meta URL.
 */
export function findUpPackageJson(
  meta: ImportMeta,
  options?: FindUpPackageJsonOptions | undefined,
): string {
  const { names = ['package.json'], stopAt } = options ?? {}
  const scriptPath = fileURLToPath(meta.url)
  const stopPath = stopAt === undefined ? undefined : path.resolve(stopAt)
  let directory = path.dirname(scriptPath)

  while (true) {
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (existsSync(candidate)) {
        return normalizePath(candidate)
      }
    }
    if (directory === stopPath || path.dirname(directory) === directory) {
      break
    }
    directory = path.dirname(directory)
  }

  throw new Error(
    `findUpPackageJson: no ${names.join(' / ')} found between ${scriptPath} and ${stopAt ?? 'filesystem root'}`,
  )
}
