import { readFileSync } from 'node:fs'
import { sharedConfigRepoVowenJsonPath } from '../paths/util.mts'

export function changelogRequiredFromConfig(config: unknown): boolean {
  if (typeof config !== 'object' || config === null) {
    return true
  }
  const release = Reflect.get(config, 'release')
  return (
    typeof release !== 'object' ||
    release === null ||
    Reflect.get(release, 'changelog') !== false
  )
}

export function changelogRequiredAt(rootPath: string): boolean {
  try {
    const configPath = sharedConfigRepoVowenJsonPath(rootPath)
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
    return changelogRequiredFromConfig(config)
  } catch {
    return true
  }
}
