import { NPM_CONTEXT_KEY, NPM_CONTEXT_LIMITS } from './types.mts'
import type {
  NpmContextSession,
  NpmContextStorage,
  NpmContextToken,
} from './types.mts'

function emptySession(generation = 0, epoch = 0): NpmContextSession {
  return {
    collectionVersion: 1,
    epoch,
    generation,
    observedAt: 0,
    records: [],
    revision: 0,
    schemaVersion: 1,
    state: 'empty',
  }
}

function encodedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

export function createNpmContextStore(
  storage: NpmContextStorage,
  options?: { now?: (() => number) | undefined } | undefined,
) {
  const opts = { __proto__: null, ...options }
  const now = opts.now ?? Date.now
  let session = emptySession()
  let invalidation = 0
  let serial: Promise<unknown> = Promise.resolve()
  function serialize<Result>(
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const result = serial.then(operation)
    serial = result.catch(() => undefined)
    return result
  }
  function compact() {
    const retainedAt = session.observedAt || session.cursor?.startedAt
    if (retainedAt && now() - retainedAt >= NPM_CONTEXT_LIMITS.idleMs) {
      session = emptySession(session.generation + 1, session.epoch + 1)
    }
    const count = session.records.length
    session.records = session.records.filter(
      record =>
        now() - record.observedAt < NPM_CONTEXT_LIMITS.idleMs &&
        encodedBytes(record) <= NPM_CONTEXT_LIMITS.pageBytes,
    )
    session.records.sort((left, right) => right.observedAt - left.observedAt)
    session.records.length = Math.min(
      session.records.length,
      NPM_CONTEXT_LIMITS.records,
    )
    if (session.records.length !== count && session.state === 'complete') {
      session.state = 'partial'
    }
    while (
      session.records.length &&
      encodedBytes({ [NPM_CONTEXT_KEY]: session }) >
        NPM_CONTEXT_LIMITS.aggregateBytes
    ) {
      session.records.pop()
      session.state = 'partial'
    }
    if (
      encodedBytes({ [NPM_CONTEXT_KEY]: session }) >
      NPM_CONTEXT_LIMITS.aggregateBytes
    ) {
      session.cursor = undefined
      session.state = 'partial'
      session.lastError = 'storage-budget'
    }
  }
  async function persist() {
    compact()
    try {
      await storage.set({ [NPM_CONTEXT_KEY]: session })
    } catch {
      session.records = session.records.slice(
        0,
        Math.floor(session.records.length / 2),
      )
      session.cursor = undefined
      session.state = 'partial'
      session.lastError = 'storage-quota'
      await storage.set({ [NPM_CONTEXT_KEY]: session })
    }
    if (
      (await storage.getBytesInUse(NPM_CONTEXT_KEY)) >
      NPM_CONTEXT_LIMITS.aggregateBytes
    ) {
      session.records = []
      session.cursor = undefined
      session.state = 'partial'
      session.lastError = 'storage-budget'
      await storage.set({ [NPM_CONTEXT_KEY]: session })
    }
  }
  async function initialize() {
    return serialize(async () => {
      await storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
      const stored = (await storage.get(NPM_CONTEXT_KEY))[NPM_CONTEXT_KEY] as
        | NpmContextSession
        | undefined
      if (
        stored?.schemaVersion === 1 &&
        stored.collectionVersion === 1 &&
        Array.isArray(stored.records)
      ) {
        session = stored
        if (session.state === 'collecting') {
          session.state = 'interrupted'
          session.generation += 1
        }
      }
      await persist()
    })
  }
  async function read() {
    return serialize(async () => {
      await persist()
      return JSON.parse(JSON.stringify(session)) as NpmContextSession
    })
  }
  function token(): NpmContextToken {
    return { epoch: session.epoch, generation: session.generation }
  }
  function current(candidate: NpmContextToken): boolean {
    return (
      candidate.epoch === session.epoch &&
      candidate.generation === session.generation
    )
  }
  function update(
    candidate: NpmContextToken,
    mutation: (value: NpmContextSession) => void,
  ) {
    const started = invalidation
    return serialize(async () => {
      if (started !== invalidation || !current(candidate)) {
        return false
      }
      mutation(session)
      session.revision += 1
      await persist()
      return true
    })
  }
  function invalidate(account?: string | undefined) {
    invalidation += 1
    session.generation += 1
    session.epoch += 1
    return serialize(async () => {
      const { epoch, generation } = session
      session = emptySession(generation, epoch)
      session.account = account
      await persist()
      return token()
    })
  }
  async function bind(account: string) {
    const started = invalidation
    await read()
    if (started !== invalidation) {
      return token()
    }
    if (session.account !== account) {
      return invalidate(account)
    }
    return token()
  }
  async function removeDocument(tabId: number) {
    return update(token(), value => {
      value.records = value.records.filter(
        record => record.document?.tabId !== tabId,
      )
      if (value.collectionDocument?.tabId === tabId) {
        value.collectionDocument = undefined
        value.cursor = undefined
        value.observedAt = 0
        if (value.state === 'collecting') {
          value.state = 'interrupted'
        }
      }
    })
  }
  return {
    __proto__: null,
    bind,
    current,
    initialize,
    invalidate,
    read,
    removeDocument,
    token,
    update,
  }
}
