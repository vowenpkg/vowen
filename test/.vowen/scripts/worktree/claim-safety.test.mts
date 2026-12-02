import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ClaimSafetyModule from '../../../../.vowen/scripts/worktree/claim-safety.mts'
import type { ActorClaims } from '../../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'

interface ClaimSafetyMockState {
  actorClaimsByStore?: Map<string, ActorClaims[]> | undefined
  claimStoreRootImpl?: ((projectDir: string | undefined) => string) | undefined
  listActorClaimsImpl?: ((store: string) => ActorClaims[]) | undefined
  lstatOverride?: ((target: string) => unknown) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeClaimSafetyMocks')
const mockState: ClaimSafetyMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ROOT_DIR = process.cwd()
const CLAIM_SAFETY_URL = pathToFileURL(
  path.join(ROOT_DIR, '.vowen/scripts/worktree/claim-safety.mts'),
).href
const CLAIMS_URL = pathToFileURL(
  path.join(ROOT_DIR, 'packages/ai/catalog/hooks/vowen/_shared/claims.mts'),
).href

const MOCK_FS_URL = 'mock:claim-safety-fs'
const MOCK_CLAIMS_URL = 'mock:claim-safety-claims'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_FS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.worktreeClaimSafetyMocks')]
          export function lstatSync(target) {
            if (state.lstatOverride) {
              return state.lstatOverride(target)
            }
            return realFs.lstatSync(target)
          }
        `,
      }
    }
    if (url === MOCK_CLAIMS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realClaims from '${CLAIMS_URL}'
          const state = globalThis[Symbol.for('vowen.test.worktreeClaimSafetyMocks')]
          export const claimConflicts = realClaims.claimConflicts
          export function claimStoreRoot(projectDir) {
            if (state.claimStoreRootImpl) {
              return state.claimStoreRootImpl(projectDir)
            }
            return realClaims.claimStoreRoot(projectDir)
          }
          export function listActorClaims(store) {
            if (state.listActorClaimsImpl) {
              return state.listActorClaimsImpl(store)
            }
            if (state.actorClaimsByStore) {
              return state.actorClaimsByStore.get(store) ?? []
            }
            return realClaims.listActorClaims(store)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLAIM_SAFETY_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: MOCK_FS_URL }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/claims.mts'
      ) {
        return { shortCircuit: true, url: MOCK_CLAIMS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { inspectWorktreeClaims } = (await import(
  CLAIM_SAFETY_URL
)) as typeof ClaimSafetyModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  mockState.actorClaimsByStore = undefined
  mockState.claimStoreRootImpl = undefined
  mockState.listActorClaimsImpl = undefined
  mockState.lstatOverride = undefined
  t.after(() => {
    mockState.actorClaimsByStore = undefined
    mockState.claimStoreRootImpl = undefined
    mockState.listActorClaimsImpl = undefined
    mockState.lstatOverride = undefined
  })
}

test('inspectWorktreeClaims returns unverified when deadline is already reached', async t => {
  resetMocks(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-safety-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const now = Date.now()
  t.mock.method(Date, 'now', () => now)

  const result = await inspectWorktreeClaims({
    candidatePath: path.join(dir, 'wt'),
    deadline: now,
    retainedPaths: [],
  })
  assert.equal(result, 'unverified')
})

test('inspectWorktreeClaims returns unverified when deadline expires during store iteration', async t => {
  resetMocks(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-safety-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const candidatePath = path.join(dir, 'wt')
  mkdirSync(candidatePath, { recursive: true })
  mockState.claimStoreRootImpl = projectDir =>
    projectDir
      ? path.join(dir, 'store-project')
      : path.join(dir, 'store-global')

  let tick = 0
  t.mock.method(Date, 'now', () => {
    tick += 1
    return tick === 1 ? 1000 : 2000
  })

  const result = await inspectWorktreeClaims({
    candidatePath,
    deadline: 1500,
    retainedPaths: [],
  })
  assert.equal(result, 'unverified')
})

test('inspectWorktreeClaims detects active peer claims and ignores non-overlapping or expired claims', async t => {
  resetMocks(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-safety-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const candidatePath = path.join(dir, 'wt-a')
  const retainedPath = path.join(dir, 'wt-b')
  const fileInCandidate = path.join(candidatePath, 'src', 'file.mts')
  mkdirSync(path.dirname(fileInCandidate), { recursive: true })
  mkdirSync(retainedPath, { recursive: true })
  writeFileSync(fileInCandidate, 'x')

  const projectStore = path.join(dir, 'store-project')
  const globalStore = path.join(dir, 'store-global')
  mockState.claimStoreRootImpl = projectDir =>
    projectDir ? projectStore : globalStore

  const now = 10_000
  t.mock.method(Date, 'now', () => now)

  // Expired / non-overlapping claims -> undefined
  mockState.actorClaimsByStore = new Map([
    [
      projectStore,
      [
        {
          actorId: 'peer1',
          claims: [
            {
              at: now - 100,
              note: 'expired',
              path: path.join(candidatePath, 'missing', 'nested.mts'),
            },
          ],
          identityKind: 'session',
          leaseExpiresAt: now - 1,
          updatedAt: now - 100,
        },
        {
          actorId: 'peer2',
          claims: [{ at: now, note: 'other', path: retainedPath }],
          identityKind: 'session',
          leaseExpiresAt: now + 60_000,
          updatedAt: now,
        },
      ],
    ],
  ])

  const cleanResult = await inspectWorktreeClaims({
    candidatePath: path.join(candidatePath, 'nonexistent-sub'),
    deadline: now + 5000,
    retainedPaths: [retainedPath],
  })
  assert.equal(cleanResult, undefined)

  // Active overlapping claim inside candidatePath (including ENOTDIR walk-up)
  mockState.actorClaimsByStore = new Map([
    [
      globalStore,
      [
        {
          actorId: 'peer3',
          claims: [
            {
              at: now,
              note: 'editing',
              path: path.join(fileInCandidate, 'not-a-dir'),
            },
          ],
          identityKind: 'session',
          leaseExpiresAt: now + 60_000,
          updatedAt: now,
        },
      ],
    ],
  ])

  const activeResult = await inspectWorktreeClaims({
    candidatePath,
    deadline: now + 5000,
    retainedPaths: [retainedPath],
  })
  assert.equal(activeResult, 'active')
})

test('inspectWorktreeClaims handles lstat errors, root fallback, and claim store exceptions', async t => {
  resetMocks(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claim-safety-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const now = 10_000
  t.mock.method(Date, 'now', () => now)
  mockState.claimStoreRootImpl = projectDir =>
    projectDir ? path.join(dir, 'store-p') : path.join(dir, 'store-g')

  // Unexpected lstat error -> thrown from canonicalClaimPath -> caught -> 'unverified'
  mockState.lstatOverride = () => {
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
  }
  assert.equal(
    await inspectWorktreeClaims({
      candidatePath: path.join(dir, 'wt'),
      deadline: now + 5000,
      retainedPaths: [],
    }),
    'unverified',
  )

  // ENOENT all the way to filesystem root -> returns path.resolve(target)
  mockState.lstatOverride = () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  mockState.actorClaimsByStore = new Map()
  assert.equal(
    await inspectWorktreeClaims({
      candidatePath: path.join(dir, 'wt'),
      deadline: now + 5000,
      retainedPaths: [],
    }),
    undefined,
  )

  // listActorClaims throws -> returns 'unverified'
  mockState.lstatOverride = undefined
  mockState.listActorClaimsImpl = () => {
    throw new Error('corrupt snapshot')
  }
  assert.equal(
    await inspectWorktreeClaims({
      candidatePath: dir,
      deadline: now + 5000,
      retainedPaths: [],
    }),
    'unverified',
  )
})
