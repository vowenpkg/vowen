import { isWin32 } from '../constants/platform.mts'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import process from 'node:process'
import { parse } from 'yaml'
import { getEnvValue } from '../env/rewire.mts'
import { resolvePnpmUserConfigPath } from '../paths.mts'

export function parsePnpmRegistryToken(source: string): string | undefined {
  const document = parse(source) as {
    _auth?:
      | {
          'https://registry.npmjs.org/'?:
            | { '@'?: { authToken?: unknown | undefined } | undefined }
            | undefined
        }
      | undefined
  } | null
  const token =
    document?._auth?.['https://registry.npmjs.org/']?.['@']?.authToken
  return typeof token === 'string' && token.trim() ? token.trim() : undefined
}

export function readPnpmRegistryToken(): string | undefined {
  const configHome =
    getEnvValue('XDG_CONFIG_HOME') ||
    (isWin32() ? getEnvValue('LOCALAPPDATA') : undefined)
  const configPath = resolvePnpmUserConfigPath(process.platform, os.homedir(), {
    configHome,
  })
  try {
    return parsePnpmRegistryToken(readFileSync(configPath, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}
