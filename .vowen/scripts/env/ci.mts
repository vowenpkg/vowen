import { isInEnv } from './rewire.mts'

export function isCI(): boolean {
  return isInEnv('CI')
}
