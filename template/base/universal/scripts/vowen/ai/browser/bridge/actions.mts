import { assertAllowedBrowserTarget } from './policy.mts'

export function browserTaskTarget(target: string): string {
  return assertAllowedBrowserTarget(target).href
}
