import assert from 'node:assert/strict'
import test from 'node:test'

import { readActionsLockBlobs } from '../../../../../.vowen/scripts/workflow/actions-lock/github.mts'
import type { ActionsLockBlobRequest } from '../../../../../.vowen/scripts/workflow/actions-lock/github.mts'

function req(
  overrides: Partial<ActionsLockBlobRequest> = {},
): ActionsLockBlobRequest {
  return {
    owner: 'actions',
    repository: 'checkout',
    commit: 'a'.repeat(40),
    path: 'action.yml',
    ...overrides,
  }
}

test('readActionsLockBlobs returns empty array for empty requests', async () => {
  let called = 0
  const result = await readActionsLockBlobs({
    executeGraphQL: async () => {
      called += 1
      return {}
    },
    requests: [],
  })
  assert.deepEqual(result, [])
  assert.equal(called, 0)
})

test('readActionsLockBlobs batches up to 4 requests and handles null objects and valid blobs', async () => {
  const queries: Array<{ query: string; variables: Record<string, string> }> =
    []
  const requests = [
    req({ repository: 'r0' }),
    req({ repository: 'r1' }),
    req({ repository: 'r2' }),
    req({ repository: 'r3' }),
    req({ repository: 'r4' }),
  ]

  const result = await readActionsLockBlobs({
    requests,
    executeGraphQL: async (query, variables) => {
      queries.push({ query, variables })
      if (queries.length === 1) {
        return {
          data: {
            b0: {
              object: {
                __typename: 'Blob',
                oid: 'oid0',
                byteSize: 5,
                isBinary: false,
                isTruncated: false,
                text: 'hello',
              },
            },
            b1: { object: null },
            b2: { object: undefined },
            b3: {
              object: {
                __typename: 'Blob',
                oid: 'oid3',
                byteSize: 2,
                isBinary: false,
                isTruncated: false,
                text: 'ok',
              },
            },
          },
        }
      }
      return {
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 'oid4',
              byteSize: 3,
              isBinary: false,
              isTruncated: false,
              text: 'end',
            },
          },
        },
      }
    },
  })

  assert.equal(queries.length, 2)
  assert.equal(Object.keys(queries[0]!.variables).length, 12)
  assert.equal(Object.keys(queries[1]!.variables).length, 3)
  assert.deepEqual(result, [
    {
      oid: 'oid0',
      byteSize: 5,
      isBinary: false,
      isTruncated: false,
      text: 'hello',
    },
    undefined,
    undefined,
    {
      oid: 'oid3',
      byteSize: 2,
      isBinary: false,
      isTruncated: false,
      text: 'ok',
    },
    {
      oid: 'oid4',
      byteSize: 3,
      isBinary: false,
      isTruncated: false,
      text: 'end',
    },
  ])
})

test('readActionsLockBlobs splits batches by URL byte limit and rejects oversized single requests', async () => {
  const mediumRequests = [
    req({ path: 'a'.repeat(4000) }),
    req({ path: 'b'.repeat(4000) }),
  ]
  let calls = 0
  const splitResult = await readActionsLockBlobs({
    requests: mediumRequests,
    executeGraphQL: async () => {
      calls += 1
      return { data: { b0: { object: null } } }
    },
  })
  assert.equal(calls, 2)
  assert.deepEqual(splitResult, [undefined, undefined])

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req({ path: 'x'.repeat(8000) })],
      executeGraphQL: async () => ({}),
    }),
    /GitHub manifest query exceeds the URL size limit/,
  )
})

test('readActionsLockBlobs surfaces GraphQL, repository, object type, and blob validation errors', async () => {
  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        errors: [{ message: 'rate limited' }, { message: 'bad query' }],
      }),
    }),
    /rate limited; bad query/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({ data: { b0: null } }),
    }),
    /actions\/checkout: manifest repository is missing or not visible/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        data: { b0: { object: { __typename: 'Tree' } } },
      }),
    }),
    /actions\/checkout:action\.yml: manifest is not a Git blob/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 123,
              byteSize: 1,
              isBinary: false,
              isTruncated: false,
              text: 'a',
            },
          },
        },
      }),
    }),
    /GitHub returned incomplete manifest metadata/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 'oid',
              byteSize: 256 * 1024 + 1,
              isBinary: false,
              isTruncated: false,
              text: 'a',
            },
          },
        },
      }),
    }),
    /manifest exceeds the 262144-byte limit/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 'oid',
              byteSize: 4,
              isBinary: true,
              isTruncated: false,
              text: undefined,
            },
          },
        },
      }),
    }),
    /manifest is binary or truncated/,
  )

  await assert.rejects(
    readActionsLockBlobs({
      requests: [req()],
      executeGraphQL: async () => ({
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 'oid',
              byteSize: 10,
              isBinary: false,
              isTruncated: false,
              text: 'abc',
            },
          },
        },
      }),
    }),
    /manifest byte size does not match GitHub metadata/,
  )
})
