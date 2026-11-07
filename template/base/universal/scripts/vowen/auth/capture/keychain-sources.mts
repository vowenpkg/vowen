/**
 * @file Headless reads of credential SOURCES macOS already stores. Readers
 *   return the raw token or undefined — storage is the caller's job (the gh/
 *   slot). See docs/vowen/agents.md/gh-token-hygiene.md.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import {
  CredentialKeychainReadError,
  credentialKeychainReadKey,
} from '../keychain/store.mts'
import { withCredentialKeychainRead } from '../keychain-prompt.mts'

const CREDENTIAL_INPUT = 'protocol=https\nhost=github.com\n'

export async function readOsxKeychainGithubCredential(): Promise<
  string | undefined
> {
  return await withCredentialKeychainRead(
    credentialKeychainReadKey({ service: 'github.com', account: 'git' }),
    async () => {
      // The helper reset drops any per-host override for github.com.
      const result = spawnSync(
        'git',
        [
          '-c',
          'credential.helper=',
          '-c',
          'credential.helper=osxkeychain',
          'credential',
          'fill',
        ],
        {
          encoding: 'utf8',
          input: CREDENTIAL_INPUT,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
      if (result.error !== undefined || result.status !== 0) {
        throw new CredentialKeychainReadError(
          result.status === 128 ? 'cancelled' : 'uncertain-failure',
          result.status,
        )
      }
      const password = /^password=(?<value>.+)$/mu
        .exec(String(result.stdout ?? ''))
        ?.groups?.['value']?.trim()
      return password !== undefined && password.length >= 20
        ? password
        : undefined
    },
  )
}
