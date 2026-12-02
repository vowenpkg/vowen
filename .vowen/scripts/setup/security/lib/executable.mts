import process from 'node:process'

import { resolveTrustedExecutable } from '../../../process/executable-path.mts'

export function whichSync(
  command: string,
  options: { nothrow: true; path?: string | undefined },
): string | null {
  const env = { ...process.env }
  if (options.path !== undefined) {
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path')
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === 'path') {
        delete env[key]
      }
    }
    env[pathKey ?? 'PATH'] = options.path
  }
  return resolveTrustedExecutable(command, { env }).binPath ?? null
}
