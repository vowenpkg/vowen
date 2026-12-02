import assert from 'node:assert/strict'
import test, { mock } from 'node:test'

import { createCiFixGithubStore } from '../../../../../../.vowen/scripts/ci/fix/task/store.mts'
import type {
  CiFixAggregateSnapshot,
  CiFixAppliedOperation,
} from '../../../../../../.vowen/scripts/ci/fix/task/snapshot.mts'
import type {
  CiFixGithubIdentity,
  CiFixGithubRequest,
  CiFixGithubResponse,
  CiFixGithubStoreConfig,
  CiFixGithubTransport,
  CiFixStoredSnapshot,
  CiFixStoreOperation,
} from '../../../../../../.vowen/scripts/ci/fix/task/store/types.mts'

const COMMIT_SHA = 'a'.repeat(40)
const BLOB_SHA_1 = 'b'.repeat(40)
const BLOB_SHA_2 = 'c'.repeat(64)
const DIGEST_1 = `sha256:${'1'.repeat(64)}`
const DIGEST_2 = `sha256:${'2'.repeat(64)}`
const DIGEST_3 = `sha256:${'3'.repeat(64)}`

function makeConfig(
  overrides: Partial<CiFixGithubStoreConfig> = {},
): CiFixGithubStoreConfig {
  return {
    repository: 'owner/repo',
    repositoryId: 101,
    branch: 'ci-fix-state',
    path: '.vowen/state/snapshot.json',
    controllerAppId: 202,
    controllerInstallationId: 303,
    ...overrides,
  }
}

function makeIdentity(
  overrides: Partial<CiFixGithubIdentity> = {},
): CiFixGithubIdentity {
  return {
    repository: 'Owner/Repo',
    repositoryId: 101,
    appId: 202,
    installationId: 303,
    ...overrides,
  }
}

function makeSnapshot(
  overrides: Partial<CiFixAggregateSnapshot> = {},
): CiFixAggregateSnapshot {
  return {
    schemaVersion: 1,
    revision: 1,
    control: {
      mode: 'running',
      epoch: 1,
      policyRevision: 'policy-1',
      actor: 'controller',
      updatedAtMs: 1000,
    },
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
    ...overrides,
  }
}

function makeOperation(
  overrides: Partial<CiFixStoreOperation> = {},
): CiFixStoreOperation {
  return {
    operationId: 'op-1',
    requestDigest: DIGEST_1,
    ...overrides,
  }
}

function encodeSnapshotContent(
  snapshot: CiFixAggregateSnapshot,
  sha = BLOB_SHA_1,
) {
  const b64 = Buffer.from(JSON.stringify(snapshot), 'utf8').toString('base64')
  // Include whitespace to verify whitespace stripping in parseContent.
  const formatted = `${b64.slice(0, 12)}\n${b64.slice(12)}`
  return {
    encoding: 'base64',
    sha,
    content: formatted,
  }
}

function makeTransport(handlers: {
  identity?: () => Promise<CiFixGithubIdentity>
  request: (
    request: CiFixGithubRequest,
    callIndex: number,
  ) => Promise<CiFixGithubResponse>
}): {
  transport: CiFixGithubTransport
  requests: CiFixGithubRequest[]
} {
  const requests: CiFixGithubRequest[] = []
  let callIndex = 0
  const transport: CiFixGithubTransport = {
    identity: handlers.identity ?? (async () => makeIdentity()),
    request: async request => {
      requests.push(request)
      const current = callIndex
      callIndex += 1
      return handlers.request(request, current)
    },
  }
  return { transport, requests }
}

test('createCiFixGithubStore validates configuration eagerly', () => {
  const dummyTransport: CiFixGithubTransport = {
    identity: async () => makeIdentity(),
    request: async () => ({ status: 200, data: {} }),
  }

  const invalidConfigs: unknown[] = [
    null,
    'not-an-object',
    makeConfig({ repository: 'bad' }),
    makeConfig({ branch: 'bad..branch' }),
    makeConfig({ path: '/leading/slash.json' }),
    makeConfig({ repositoryId: 0 }),
    makeConfig({ controllerAppId: -5 }),
    makeConfig({ controllerInstallationId: 1.5 }),
  ]

  for (const config of invalidConfigs) {
    assert.throws(
      () =>
        createCiFixGithubStore(
          config as CiFixGithubStoreConfig,
          dummyTransport,
        ),
      {
        name: 'TypeError',
        message: 'CI task store configuration is invalid',
      },
    )
  }
})

test('read verifies actor identity, fetches ref and content, and parses snapshot', async () => {
  const snapshot = makeSnapshot()
  const { transport, requests } = makeTransport({
    request: async req => {
      if (req.endpoint.includes('/git/ref/')) {
        return { status: 200, data: { object: { sha: COMMIT_SHA } } }
      }
      return { status: 200, data: encodeSnapshotContent(snapshot) }
    },
  })

  const store = createCiFixGithubStore(makeConfig(), transport)
  const stored = await store.read()

  assert.deepEqual(stored, { blobSha: BLOB_SHA_1, snapshot })
  assert.deepEqual(requests, [
    {
      method: 'GET',
      endpoint: '/repos/owner/repo/git/ref/heads/ci-fix-state',
    },
    {
      method: 'GET',
      endpoint: `/repos/owner/repo/contents/.vowen/state/snapshot.json?ref=${COMMIT_SHA}`,
    },
  ])
})

test('read rejects mismatched actor identity and invalid GitHub responses', async () => {
  const badIdentities: unknown[] = [
    null,
    { ...makeIdentity(), repository: 123 },
    makeIdentity({ repository: 'other/repo' }),
    makeIdentity({ repositoryId: 999 }),
    makeIdentity({ appId: 999 }),
    makeIdentity({ installationId: 999 }),
  ]

  for (const identity of badIdentities) {
    const { transport } = makeTransport({
      identity: async () => identity as CiFixGithubIdentity,
      request: async () => ({ status: 200, data: {} }),
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    await assert.rejects(() => store.read(), {
      message: 'GitHub actor identity does not match the configured controller',
    })
  }

  // Non-200 ref read
  {
    const { transport } = makeTransport({
      request: async () => ({ status: 404, data: {} }),
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    await assert.rejects(() => store.read(), {
      message: 'branch ref read returned status 404',
    })
  }

  // Invalid commit SHA in ref response (also exercises array/null data in asRecord)
  for (const badRefData of [null, [], { object: { sha: 'bad-sha' } }]) {
    const { transport } = makeTransport({
      request: async () => ({ status: 200, data: badRefData }),
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    await assert.rejects(() => store.read(), {
      message: 'branch ref response has no valid commit SHA',
    })
  }

  // Non-200 content read
  {
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : { status: 500, data: {} },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    await assert.rejects(() => store.read(), {
      message: 'snapshot read returned status 500',
    })
  }

  // Bad content payloads
  const oversizedBase64 = Buffer.alloc(256 * 1024 + 1, 0x61).toString('base64')
  const invalidUtf8Base64 = Buffer.from([0xff, 0xfe, 0xfd]).toString('base64')
  const badContents: Array<[unknown, RegExp]> = [
    [
      { encoding: 'utf-8', sha: BLOB_SHA_1, content: 'e30=' },
      /base64 encoding/,
    ],
    [{ encoding: 'base64', sha: BLOB_SHA_1, content: 42 }, /base64 encoding/],
    [{ encoding: 'base64', sha: 'short', content: 'e30=' }, /invalid blob SHA/],
    [
      { encoding: 'base64', sha: BLOB_SHA_1, content: 'not-b64!' },
      /not valid base64/,
    ],
    [
      { encoding: 'base64', sha: BLOB_SHA_1, content: '   ' },
      /not valid base64/,
    ],
    [
      { encoding: 'base64', sha: BLOB_SHA_1, content: 'abc' },
      /not valid base64/,
    ],
    [
      { encoding: 'base64', sha: BLOB_SHA_1, content: oversizedBase64 },
      /256 KiB store limit/,
    ],
    [
      { encoding: 'base64', sha: BLOB_SHA_1, content: invalidUtf8Base64 },
      /encoded data was not valid/i,
    ],
  ]

  for (const [badContent, pattern] of badContents) {
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : { status: 200, data: badContent },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    await assert.rejects(() => store.read(), pattern)
  }
})

test('compareAndSwap commits a valid transition and sends expected PUT payload', async () => {
  const prevSnapshot = makeSnapshot({
    revision: 1,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
    ],
  })
  const nextSnapshot = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
      { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 2 },
    ],
  })
  const operation = makeOperation({
    operationId: 'op-1',
    requestDigest: DIGEST_2,
  })

  const { transport, requests } = makeTransport({
    request: async req => {
      if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
        return { status: 200, data: { object: { sha: COMMIT_SHA } } }
      }
      if (req.method === 'GET') {
        return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
      }
      return { status: 200, data: { content: { sha: BLOB_SHA_2 } } }
    },
  })

  const store = createCiFixGithubStore(makeConfig(), transport)
  const result = await store.compareAndSwap(
    { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
    nextSnapshot,
    operation,
  )

  assert.deepEqual(result, {
    status: 'committed',
    value: { blobSha: BLOB_SHA_2, snapshot: nextSnapshot },
    reconciled: false,
  })
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[2], {
    method: 'PUT',
    endpoint: '/repos/owner/repo/contents/.vowen/state/snapshot.json',
    body: {
      message: 'Update CI task snapshot',
      branch: 'ci-fix-state',
      sha: BLOB_SHA_1,
      content: Buffer.from(JSON.stringify(nextSnapshot), 'utf8').toString(
        'base64',
      ),
    },
  })
})

test('compareAndSwap rejects malformed inputs, CAS violations, and non-Error throws', async () => {
  const { transport } = makeTransport({
    request: async () => ({ status: 200, data: {} }),
  })
  const store = createCiFixGithubStore(makeConfig(), transport)

  const prevSnapshot = makeSnapshot({
    revision: 1,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
    ],
  })
  const validNext = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
      { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 2 },
    ],
  })
  const op = makeOperation({ operationId: 'op-1', requestDigest: DIGEST_2 })

  // Non-Error throw in validation block exercises fallback errorMessage
  const throwingPrevious = {
    get blobSha(): string {
      // eslint-disable-next-line no-throw-literal
      throw 'non-error-value'
    },
    snapshot: prevSnapshot,
  } as unknown as CiFixStoredSnapshot
  assert.deepEqual(
    await store.compareAndSwap(throwingPrevious, validNext, op),
    {
      status: 'rejected',
      reason: 'snapshot store operation failed',
    },
  )

  // Invalid blobSha or operation
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: 'bad-sha', snapshot: prevSnapshot },
      validNext,
      op,
    ),
    {
      status: 'rejected',
      reason: 'previous snapshot or store operation is invalid',
    },
  )
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      validNext,
      null as unknown as CiFixStoreOperation,
    ),
    {
      status: 'rejected',
      reason: 'previous snapshot or store operation is invalid',
    },
  )
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      validNext,
      makeOperation({ operationId: '  ' }),
    ),
    {
      status: 'rejected',
      reason: 'previous snapshot or store operation is invalid',
    },
  )

  // Revision does not increment by 1
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      makeSnapshot({
        revision: 3,
        operations: [
          { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
          { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 3 },
        ],
      }),
      op,
    ),
    {
      status: 'rejected',
      reason: 'next snapshot revision must increment by one',
    },
  )

  // Proposed operation missing, digest mismatch, or appliedRevision != newSnapshot.revision
  const missingOpNext = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
    ],
  })
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      missingOpNext,
      op,
    ),
    {
      status: 'rejected',
      reason: 'next snapshot does not contain the proposed operation',
    },
  )

  const wrongDigestNext = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
      { operationId: 'op-1', requestDigest: DIGEST_3, appliedRevision: 2 },
    ],
  })
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      wrongDigestNext,
      op,
    ),
    {
      status: 'rejected',
      reason: 'next snapshot does not contain the proposed operation',
    },
  )

  const wrongAppliedRevNext = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_1, appliedRevision: 1 },
      { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 1 },
    ],
  })
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      wrongAppliedRevNext,
      op,
    ),
    {
      status: 'rejected',
      reason: 'next snapshot does not contain the proposed operation',
    },
  )

  // Mutating or dropping a prior operation receipt
  const changedPriorNext = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-0', requestDigest: DIGEST_3, appliedRevision: 1 },
      { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 2 },
    ],
  })
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      changedPriorNext,
      op,
    ),
    {
      status: 'rejected',
      reason: 'next snapshot changes a prior operation receipt',
    },
  )
})

test('compareAndSwap reconciles prior operation already present in previous snapshot', async () => {
  const prevOp: CiFixAppliedOperation = {
    operationId: 'op-1',
    requestDigest: DIGEST_1,
    appliedRevision: 1,
  }
  const prevSnapshot = makeSnapshot({ revision: 1, operations: [prevOp] })
  const nextSnapshot = makeSnapshot({
    revision: 2,
    operations: [
      prevOp,
      { operationId: 'op-2', requestDigest: DIGEST_2, appliedRevision: 2 },
    ],
  })

  // 1. Prior operation digest mismatch rejects without network calls
  {
    const { transport, requests } = makeTransport({
      request: async () => ({ status: 200, data: {} }),
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        makeOperation({ operationId: 'op-1', requestDigest: DIGEST_2 }),
      ),
      {
        status: 'rejected',
        reason: 'operation ID has a different request digest',
      },
    )
    assert.equal(requests.length, 0)
  }

  // 2. Re-read failure returns unknown
  {
    const { transport } = makeTransport({
      request: async () => {
        throw new Error('network down')
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        makeOperation({ operationId: 'op-1', requestDigest: DIGEST_1 }),
      ),
      { status: 'unknown' },
    )
  }

  // 3. Re-read does not contain the operation -> conflict
  {
    const remoteSnapshot = makeSnapshot({ revision: 1, operations: [] })
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : { status: 200, data: encodeSnapshotContent(remoteSnapshot) },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        makeOperation({ operationId: 'op-1', requestDigest: DIGEST_1 }),
      ),
      { status: 'conflict' },
    )
  }

  // 4. Re-read has operation with different request digest -> rejected
  {
    const remoteSnapshot = makeSnapshot({
      revision: 1,
      operations: [
        { operationId: 'op-1', requestDigest: DIGEST_3, appliedRevision: 1 },
      ],
    })
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : { status: 200, data: encodeSnapshotContent(remoteSnapshot) },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        makeOperation({ operationId: 'op-1', requestDigest: DIGEST_1 }),
      ),
      {
        status: 'rejected',
        reason: 'operation ID has a different request digest',
      },
    )
  }

  // 5. Re-read confirms persisted operation -> committed reconciled
  {
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : {
              status: 200,
              data: encodeSnapshotContent(prevSnapshot, BLOB_SHA_2),
            },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        makeOperation({ operationId: 'op-1', requestDigest: DIGEST_1 }),
      ),
      {
        status: 'committed',
        value: { blobSha: BLOB_SHA_2, snapshot: prevSnapshot },
        reconciled: true,
      },
    )
  }
})

test('compareAndSwap detects pre-write read errors, blobSha conflicts, and snapshot conflicts', async () => {
  const prevSnapshot = makeSnapshot({ revision: 1 })
  const nextSnapshot = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-1', requestDigest: DIGEST_1, appliedRevision: 2 },
    ],
  })
  const op = makeOperation()

  // Pre-write read throws -> rejected
  {
    const { transport } = makeTransport({
      request: async () => {
        throw new Error('ref read exploded')
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'rejected', reason: 'ref read exploded' },
    )
  }

  // blobSha mismatch -> conflict
  {
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : {
              status: 200,
              data: encodeSnapshotContent(prevSnapshot, BLOB_SHA_2),
            },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'conflict' },
    )
  }

  // Same blobSha, different snapshot contents -> conflict
  {
    const alteredRemote = makeSnapshot({
      revision: 1,
      control: {
        ...prevSnapshot.control,
        updatedAtMs: 2000,
      },
    })
    const { transport } = makeTransport({
      request: async req =>
        req.endpoint.includes('/git/ref/')
          ? { status: 200, data: { object: { sha: COMMIT_SHA } } }
          : {
              status: 200,
              data: encodeSnapshotContent(alteredRemote, BLOB_SHA_1),
            },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'conflict' },
    )
  }
})

test('compareAndSwap handles PUT responses (409, 422, 201, 4xx, 5xx) and transport throws with reconciliation', async () => {
  const prevSnapshot = makeSnapshot({ revision: 1 })
  const nextSnapshot = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-1', requestDigest: DIGEST_1, appliedRevision: 2 },
    ],
  })
  const op = makeOperation()

  // 409 -> conflict
  {
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        return { status: 409, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'conflict' },
    )
  }

  // 422 where reconcile succeeds -> committed(reconciled: true)
  {
    let getCount = 0
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          getCount += 1
          const snap = getCount === 1 ? prevSnapshot : nextSnapshot
          const sha = getCount === 1 ? BLOB_SHA_1 : BLOB_SHA_2
          return { status: 200, data: encodeSnapshotContent(snap, sha) }
        }
        return { status: 422, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      {
        status: 'committed',
        value: { blobSha: BLOB_SHA_2, snapshot: nextSnapshot },
        reconciled: true,
      },
    )
  }

  // 422 where reconcile does not commit -> rejected
  {
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        return { status: 422, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'rejected', reason: 'GitHub rejected the snapshot update' },
    )
  }

  // 201 with valid content sha -> committed(reconciled: false)
  {
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        return { status: 201, data: { content: { sha: BLOB_SHA_2 } } }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      {
        status: 'committed',
        value: { blobSha: BLOB_SHA_2, snapshot: nextSnapshot },
        reconciled: false,
      },
    )
  }

  // 200 missing content sha -> reconciles
  {
    let getCount = 0
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          getCount += 1
          const snap = getCount === 1 ? prevSnapshot : nextSnapshot
          const sha = getCount === 1 ? BLOB_SHA_1 : BLOB_SHA_2
          return { status: 200, data: encodeSnapshotContent(snap, sha) }
        }
        return { status: 200, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      {
        status: 'committed',
        value: { blobSha: BLOB_SHA_2, snapshot: nextSnapshot },
        reconciled: true,
      },
    )
  }

  // Other 4xx (e.g. 403) -> rejected with status
  {
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        return { status: 403, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      {
        status: 'rejected',
        reason: 'GitHub rejected the snapshot update with status 403',
      },
    )
  }

  // 503 -> reconciles; test all reconcile failure branches:
  // (a) reread throws -> unknown
  {
    let getCount = 0
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          getCount += 1
          if (getCount === 1) {
            return { status: 200, data: { object: { sha: COMMIT_SHA } } }
          }
          throw new Error('reread failed')
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        return { status: 503, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'unknown' },
    )
  }

  // (b) PUT throws & reread lacks operation -> unknown
  {
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          return { status: 200, data: encodeSnapshotContent(prevSnapshot) }
        }
        throw new Error('socket timeout')
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'unknown' },
    )
  }

  // (c) reread has operation with different requestDigest -> rejected
  {
    let getCount = 0
    const conflictingSnapshot = makeSnapshot({
      revision: 2,
      operations: [
        { operationId: 'op-1', requestDigest: DIGEST_2, appliedRevision: 2 },
      ],
    })
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          getCount += 1
          return {
            status: 200,
            data: encodeSnapshotContent(
              getCount === 1 ? prevSnapshot : conflictingSnapshot,
            ),
          }
        }
        return { status: 502, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      {
        status: 'rejected',
        reason: 'operation ID has a different request digest',
      },
    )
  }

  // (d) reread has operation with appliedRevision < proposed.revision -> unknown
  {
    let getCount = 0
    const staleOpSnapshot = makeSnapshot({
      revision: 2,
      operations: [
        { operationId: 'op-1', requestDigest: DIGEST_1, appliedRevision: 1 },
      ],
    })
    const { transport } = makeTransport({
      request: async req => {
        if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
          return { status: 200, data: { object: { sha: COMMIT_SHA } } }
        }
        if (req.method === 'GET') {
          getCount += 1
          return {
            status: 200,
            data: encodeSnapshotContent(
              getCount === 1 ? prevSnapshot : staleOpSnapshot,
            ),
          }
        }
        return { status: 500, data: {} }
      },
    })
    const store = createCiFixGithubStore(makeConfig(), transport)
    assert.deepEqual(
      await store.compareAndSwap(
        { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
        nextSnapshot,
        op,
      ),
      { status: 'unknown' },
    )
  }
})

test('compareAndSwap handles createPutBody serialization failure cleanly', async t => {
  const prevSnapshot = makeSnapshot({ revision: 1 })
  const nextSnapshot = makeSnapshot({
    revision: 2,
    operations: [
      { operationId: 'op-1', requestDigest: DIGEST_1, appliedRevision: 2 },
    ],
  })
  const op = makeOperation()

  const encodedPrev = encodeSnapshotContent(prevSnapshot)
  const { transport } = makeTransport({
    request: async req => {
      if (req.method === 'GET' && req.endpoint.includes('/git/ref/')) {
        return { status: 200, data: { object: { sha: COMMIT_SHA } } }
      }
      return { status: 200, data: encodedPrev }
    },
  })

  const originalStringify = JSON.stringify
  let stringifyCalls = 0
  const stringifyMock = mock.method(
    JSON,
    'stringify',
    (
      value: unknown,
      replacer?: Parameters<typeof JSON.stringify>[1],
      space?: Parameters<typeof JSON.stringify>[2],
    ) => {
      stringifyCalls += 1
      // Calls:
      // 1-2: parseCiFixAggregateSnapshot(previous.snapshot) & (next)
      // 3: parseCiFixAggregateSnapshot inside readVerifiedSnapshot
      // 4-5: sameSnapshot(current.snapshot, oldSnapshot)
      // 6: createPutBody(config, previousBlobSha, next)
      if (stringifyCalls === 6) {
        throw new Error('forced serialization failure')
      }
      return originalStringify(value, replacer as never, space)
    },
  )
  t.after(() => stringifyMock.mock.restore())

  const store = createCiFixGithubStore(makeConfig(), transport)
  assert.deepEqual(
    await store.compareAndSwap(
      { blobSha: BLOB_SHA_1, snapshot: prevSnapshot },
      nextSnapshot,
      op,
    ),
    { status: 'rejected', reason: 'forced serialization failure' },
  )
})
