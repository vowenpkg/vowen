import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  LEGACY_LEDGER_PACK,
  LEGACY_LEDGER_SOURCE_SHA256,
} from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface CaptureResult {
  code: number
  stdout: string
}

interface GenesisMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<CaptureResult> | CaptureResult
  rootPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.releaseRecordGenesisMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-genesis-test-'))

const mockState: GenesisMockState = {
  captureCalls: [],
  captureHandler: () => ({ code: 0, stdout: '' }),
  rootPath: tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:genesis-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseRecordGenesisMocks')]
          export const rootPath = state.rootPath
          export async function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args: [...args], cwd })
            return state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/release/record/genesis.mts',
      ) &&
      specifier === '../../registry/shared.mts'
    ) {
      return { shortCircuit: true, url: 'mock:genesis-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createReleaseLedgerGenesis,
  pushReleaseLedgerGenesis,
  readInitializationReceipt,
  RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX,
  validRepositorySlug,
  verifyLocalGenesis,
  writeInitializationReceipt,
} = await import('../../../../../.vowen/scripts/release/record/genesis.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

const SHA_A = 'a'.repeat(40)
const SHA_256 = 'b'.repeat(64)
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const REPO = 'Owner/Repo'
const LOWER_REPO = 'owner/repo'

function resetMocks(): void {
  mockState.captureCalls.length = 0
  mockState.captureHandler = () => ({ code: 0, stdout: '' })
}

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-genesis-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function baseReceipt(overrides: Record<string, unknown> = {}) {
  return {
    repository: LOWER_REPO,
    ref: 'refs/heads/vowen-release-ledger',
    sha: SHA_A,
    state: 'pending' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
    freshSetup: false,
    ...overrides,
  }
}

test('RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX and validRepositorySlug validate slugs', () => {
  assert.equal(
    RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX,
    'Initialize vowen release ledger for ',
  )
  assert.equal(validRepositorySlug('owner/repo'), true)
  assert.equal(validRepositorySlug('a.b-1/c_d.2'), true)
  assert.equal(validRepositorySlug('owner'), false)
  assert.equal(validRepositorySlug('owner/repo/extra'), false)
  assert.equal(validRepositorySlug('./repo'), false)
  assert.equal(validRepositorySlug('../repo'), false)
  assert.equal(validRepositorySlug('owner/.'), false)
  assert.equal(validRepositorySlug('owner/..'), false)
  assert.equal(validRepositorySlug('owner/bad$name'), false)
})

test('writeInitializationReceipt and readInitializationReceipt handle .git directories, gitdir files, commondir, and ENOENT', t => {
  const repoDir = makeTempRepo(t)
  mkdirSync(path.join(repoDir, '.git'))

  assert.equal(readInitializationReceipt(REPO, repoDir), undefined)

  const receipt = baseReceipt()
  writeInitializationReceipt(receipt, repoDir)
  assert.deepEqual(readInitializationReceipt(REPO, repoDir), receipt)

  // Worktree-style .git file + commondir resolution
  const worktreeDir = makeTempRepo(t)
  const commonGitDir = path.join(worktreeDir, 'common-git')
  const worktreeGitDir = path.join(commonGitDir, 'worktrees', 'wt1')
  mkdirSync(worktreeGitDir, { recursive: true })
  writeFileSync(
    path.join(worktreeDir, '.git'),
    `gitdir: ${path.relative(worktreeDir, worktreeGitDir)}\n`,
  )
  writeFileSync(path.join(worktreeGitDir, 'commondir'), '../..\n')

  writeInitializationReceipt(
    baseReceipt({
      sha: SHA_256,
      state: 'completed',
      completedSha: SHA_256,
      rulesetId: '42',
      rulesetCreatedAt: '2026-01-01T00:00:01Z',
      recovery: {
        recordedAt: '2026-01-01T00:01:00Z',
        evidence: {
          repository: LOWER_REPO,
          repositoryId: 10,
          rulesetId: 42,
          rulesetVersionId: 1,
          failedSuiteId: 7,
          failedSha: SHA_A,
          failedAt: '2026-01-01T00:00:02Z',
          rulesetCreatedAt: '2026-01-01T00:00:01Z',
          sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
          sourcePack: LEGACY_LEDGER_PACK,
          logSha256: 'c'.repeat(64),
        },
      },
    }),
    worktreeDir,
  )
  const readBack = readInitializationReceipt(REPO, worktreeDir)
  assert.equal(readBack?.sha, SHA_256)
  assert.equal(readBack?.completedSha, SHA_256)
  assert.equal(readBack?.rulesetId, '42')
  assert.equal(readBack?.recovery?.evidence.rulesetId, 42)

  // Verify the file landed under commonGitDir
  const raw = readFileSync(
    path.join(
      commonGitDir,
      'vowen-release-record-initialization',
      'owner--repo.json',
    ),
    'utf8',
  )
  assert.ok(raw.endsWith('\n'))
})

test('readInitializationReceipt rejects invalid .git pointers, non-ENOENT fs errors, and malformed receipts', t => {
  const badPointerDir = makeTempRepo(t)
  writeFileSync(path.join(badPointerDir, '.git'), 'invalid pointer\n')
  assert.throws(() => readInitializationReceipt(REPO, badPointerDir), {
    message: 'Cannot locate the local Git metadata directory.',
  })

  // commondir as directory triggers non-ENOENT error (EISDIR)
  const commonDirIsDir = makeTempRepo(t)
  mkdirSync(path.join(commonDirIsDir, '.git', 'commondir'), { recursive: true })
  assert.throws(() => readInitializationReceipt(REPO, commonDirIsDir))

  // receipt file as directory triggers non-ENOENT error (EISDIR)
  const receiptIsDir = makeTempRepo(t)
  mkdirSync(
    path.join(
      receiptIsDir,
      '.git',
      'vowen-release-record-initialization',
      'owner--repo.json',
    ),
    { recursive: true },
  )
  assert.throws(() => readInitializationReceipt(REPO, receiptIsDir))

  const repoDir = makeTempRepo(t)
  const receiptFile = path.join(
    repoDir,
    '.git',
    'vowen-release-record-initialization',
    'owner--repo.json',
  )
  mkdirSync(path.dirname(receiptFile), { recursive: true })

  const writeRaw = (data: unknown) => {
    writeFileSync(receiptFile, JSON.stringify(data))
  }

  writeRaw('not-an-object')
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    name: 'TypeError',
    message: 'Release record API returned an invalid object.',
  })

  writeRaw({ ...baseReceipt(), ref: '' })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    name: 'TypeError',
    message: 'Release record API returned an invalid string.',
  })

  writeRaw({ ...baseReceipt(), repository: 'other/repo' })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    message:
      'Release ledger initialization receipt does not match this destination.',
  })

  writeRaw({ ...baseReceipt(), sha: 'short' })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    message:
      'Release ledger initialization receipt does not match this destination.',
  })

  writeRaw({ ...baseReceipt(), rulesetId: '10' })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    message: 'Release ledger initialization receipt is incomplete.',
  })

  writeRaw({
    ...baseReceipt(),
    rulesetId: '',
    rulesetCreatedAt: '2026-01-01T00:00:00Z',
  })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    message: 'Release ledger initialization receipt is invalid.',
  })

  writeRaw({
    ...baseReceipt(),
    rulesetId: '10',
    rulesetCreatedAt: 'not-a-timestamp',
  })
  assert.throws(() => readInitializationReceipt(REPO, repoDir), {
    message: 'Release ledger initialization receipt is invalid.',
  })
})

test('verifyLocalGenesis validates commit structure, empty tree, no parents, and signature', async () => {
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\r\nauthor Test <t@example.com> 0 +0000\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    if (args[1] === 'verify-commit') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }

  await verifyLocalGenesis(REPO, SHA_A, tempRoot)
  assert.equal(mockState.captureCalls.length, 3)

  // Missing separator
  resetMocks()
  mockState.captureHandler = () => ({ code: 0, stdout: `tree ${EMPTY_TREE}` })
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger genesis commit message is invalid.',
  })

  // Wrong message
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: `tree ${EMPTY_TREE}\n\nwrong message\n`,
  })
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger genesis commit message is invalid.',
  })

  // Missing tree header
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: `author Test\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
  })
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger genesis must have an empty tree and no parents.',
  })

  // Has parent header
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: `tree ${EMPTY_TREE}\nparent ${SHA_A}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
  })
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger genesis must have an empty tree and no parents.',
  })

  // Non-empty tree
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    return { code: 0, stdout: '100644 blob abc\tfile.txt\n' }
  }
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger genesis must have an empty tree and no parents.',
  })

  // Git command failure
  resetMocks()
  mockState.captureHandler = () => ({ code: 1, stdout: '' })
  await assert.rejects(() => verifyLocalGenesis(REPO, SHA_A, tempRoot), {
    message: 'Release ledger initialization Git command failed: git cat-file.',
  })
})

test('createReleaseLedgerGenesis validates slug, reuses bound receipts, and creates + persists a new genesis', async t => {
  await assert.rejects(() => createReleaseLedgerGenesis('invalid-slug'), {
    message: 'Release ledger destination must be an owner/name slug.',
  })

  // Default repositoryPath (tempRoot) with fresh creation
  resetMocks()
  mkdirSync(path.join(tempRoot, '.git'), { recursive: true })
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'hash-object') {
      return { code: 0, stdout: `${EMPTY_TREE}\n` }
    }
    if (args[1] === 'commit-tree') {
      return { code: 0, stdout: `${SHA_A}\n` }
    }
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    if (args[1] === 'verify-commit') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }

  const createdSha = await createReleaseLedgerGenesis(REPO)
  assert.equal(createdSha, SHA_A)
  const stored = readInitializationReceipt(REPO, tempRoot)
  assert.equal(stored?.sha, SHA_A)
  assert.equal(stored?.state, 'pending')
  assert.equal(stored?.freshSetup, false)

  // Reusing existing non-fresh receipt with freshSetup: true rejects
  await assert.rejects(
    () => createReleaseLedgerGenesis(REPO, { freshSetup: true }),
    {
      message:
        'Release ledger receipt is not bound to a fresh setup preflight.',
    },
  )

  // Reusing existing receipt with matching freshSetup returns existing sha
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    if (args[1] === 'verify-commit') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }
  const reusedSha = await createReleaseLedgerGenesis(REPO)
  assert.equal(reusedSha, SHA_A)
  assert.equal(
    mockState.captureCalls.some(c => c.args.includes('commit-tree')),
    false,
  )

  // Explicit repositoryPath with freshSetup: true
  const customRepo = makeTempRepo(t)
  mkdirSync(path.join(customRepo, '.git'))
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'hash-object') {
      return { code: 0, stdout: `${EMPTY_TREE}\n` }
    }
    if (args[1] === 'commit-tree') {
      return { code: 0, stdout: `${SHA_A}\n` }
    }
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
  const freshSha = await createReleaseLedgerGenesis(REPO, {
    freshSetup: true,
    repositoryPath: customRepo,
  })
  assert.equal(freshSha, SHA_A)
  assert.equal(readInitializationReceipt(REPO, customRepo)?.freshSetup, true)
})

test('pushReleaseLedgerGenesis verifies local genesis, pushes with force-with-lease, and handles rejection', async () => {
  await assert.rejects(
    () =>
      pushReleaseLedgerGenesis(
        'bad-slug',
        SHA_A,
        'https://github.com/owner/repo.git',
      ),
    {
      message: 'Release ledger destination must be an owner/name slug.',
    },
  )

  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    if (args[1] === 'verify-commit') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'push') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }

  await pushReleaseLedgerGenesis(
    REPO,
    SHA_A,
    'https://github.com/owner/repo.git',
  )
  const pushCall = mockState.captureCalls.at(-1)!
  assert.equal(pushCall.cmd, 'git')
  assert.deepEqual(pushCall.args, [
    'push',
    '--porcelain',
    '--no-follow-tags',
    '--force-with-lease=refs/heads/vowen-release-ledger:',
    'https://github.com/owner/repo.git',
    `${SHA_A}:refs/heads/vowen-release-ledger`,
  ])

  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === 'cat-file' && args[3] === SHA_A) {
      return {
        code: 0,
        stdout: `tree ${EMPTY_TREE}\n\n${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${LOWER_REPO}\n`,
      }
    }
    if (args[1] === 'cat-file' && args[3] === EMPTY_TREE) {
      return { code: 0, stdout: '' }
    }
    if (args[1] === 'verify-commit') {
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: '' }
  }

  await assert.rejects(
    () =>
      pushReleaseLedgerGenesis(
        REPO,
        SHA_A,
        'https://github.com/owner/repo.git',
        { repositoryPath: tempRoot },
      ),
    {
      message: 'Release ledger branch creation was rejected.',
    },
  )
})
