import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EMPTY_GIT_TREE_SHA,
  isVerifiedReleaseLedgerGenesis,
} from '../../../../../.vowen/scripts/release/record/genesis-validation.mts'

const VALID_SHA = 'a'.repeat(40)
const REPOSITORY = 'Owner/Repo'

function validResponse() {
  return {
    sha: VALID_SHA,
    verification: { verified: true },
    message: 'Initialize vowen release ledger for owner/repo',
    parents: [],
    tree: { sha: EMPTY_GIT_TREE_SHA },
  }
}

test('isVerifiedReleaseLedgerGenesis accepts a valid verified parentless empty-tree commit', () => {
  assert.equal(
    isVerifiedReleaseLedgerGenesis(validResponse(), VALID_SHA, REPOSITORY),
    true,
  )
})

test('isVerifiedReleaseLedgerGenesis rejects invalid requestedSha or non-plain response objects', () => {
  assert.equal(
    isVerifiedReleaseLedgerGenesis(validResponse(), 'not-a-sha', REPOSITORY),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(validResponse(), 'A'.repeat(40), REPOSITORY),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(null, VALID_SHA, REPOSITORY),
    false,
  )
  assert.equal(isVerifiedReleaseLedgerGenesis([], VALID_SHA, REPOSITORY), false)
  class CustomResponse {}
  assert.equal(
    isVerifiedReleaseLedgerGenesis(new CustomResponse(), VALID_SHA, REPOSITORY),
    false,
  )
})

test('isVerifiedReleaseLedgerGenesis rejects invalid verification or tree objects', () => {
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), verification: null },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), tree: 'not-an-object' },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
})

test('isVerifiedReleaseLedgerGenesis rejects mismatched sha, unverified signature, wrong message, parents, or non-empty tree', () => {
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), sha: 'b'.repeat(40) },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), verification: { verified: false } },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      {
        ...validResponse(),
        message: 'Initialize vowen release ledger for other/repo',
      },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), parents: [{ sha: 'b'.repeat(40) }] },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), parents: {} },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
  assert.equal(
    isVerifiedReleaseLedgerGenesis(
      { ...validResponse(), tree: { sha: 'c'.repeat(40) } },
      VALID_SHA,
      REPOSITORY,
    ),
    false,
  )
})
