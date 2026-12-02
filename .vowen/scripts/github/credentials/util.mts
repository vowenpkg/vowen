import { CI_SECRET_NAMES } from '../ci/catalog.mts'

export type GithubCredentialRole = 'pr' | 'release'

export function githubAppCredentialNames(role: GithubCredentialRole): {
  clientId: string
  privateKey: string
} {
  if (role !== 'pr' && role !== 'release') {
    throw new Error(
      'GitHub App credential role is invalid. Where: credential selection. Saw: an unsupported role. Fix: select pr or release.',
    )
  }
  const prefix = `VOWEN_${role.toUpperCase()}`
  const clientId = `${prefix}_CLIENT_ID`
  const privateKey = `${prefix}_APP_PRIVATE_KEY`
  if (
    !CI_SECRET_NAMES.includes(clientId) ||
    !CI_SECRET_NAMES.includes(privateKey)
  ) {
    throw new Error(
      'GitHub App credentials are undeclared. Where: canonical CI credential catalog. Saw: a missing role credential. Fix: reconcile the declared App credential names.',
    )
  }
  const credentials = { __proto__: null, clientId, privateKey }
  return credentials
}
