import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from './genesis-contract.mts'

export const EMPTY_GIT_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export function isVerifiedReleaseLedgerGenesis(
  response: unknown,
  requestedSha: string,
  repository: string,
): boolean {
  if (!/^[a-f0-9]{40}$/u.test(requestedSha) || !isPlainObject(response)) {
    return false
  }
  const verification = response['verification']
  const tree = response['tree']
  const parents = response['parents']
  if (!isPlainObject(verification) || !isPlainObject(tree)) {
    return false
  }
  return (
    response['sha'] === requestedSha &&
    verification['verified'] === true &&
    response['message'] ===
      `${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${repository.toLowerCase()}` &&
    Array.isArray(parents) &&
    parents.length === 0 &&
    tree['sha'] === EMPTY_GIT_TREE_SHA
  )
}
