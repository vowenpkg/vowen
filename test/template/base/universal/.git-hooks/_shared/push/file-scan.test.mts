import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as FileScanModule from '../../../../../../../template/base/universal/.git-hooks/_shared/push/file-scan.mts'
import type { BlobMetadata } from '../../../../../../../template/base/universal/.git-hooks/_shared/push/blob-reader.mts'

interface LogEntry {
  level: 'debug' | 'error' | 'fail' | 'info' | 'substep' | 'success' | 'warn'
  message: string
}

interface GitSyncResult {
  status: number | null
  stderr: Buffer | string
  stdout: Buffer | string
}

interface MockState {
  debugMessages: string[]
  gitSyncImpl?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => GitSyncResult)
    | undefined
  logs: LogEntry[]
  readBlobBodiesImpl?:
    | ((
        metadata: readonly BlobMetadata[],
        cwd: string,
        consume: (oid: string, body: Buffer) => void,
      ) => void)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.push.file-scan.test.mocks')
const mockState: MockState = {
  debugMessages: [],
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ROOT_DIR = process.cwd()
const SHARED_DIR = path.resolve(
  ROOT_DIR,
  'template/base/universal/.git-hooks/_shared',
)
const FILE_SCAN_URL = pathToFileURL(
  path.join(SHARED_DIR, 'push/file-scan.mts'),
).href
const RUNTIME_URL = pathToFileURL(path.join(SHARED_DIR, 'runtime.mts')).href
const CHECK_OUTPUT_URL = pathToFileURL(
  path.join(SHARED_DIR, 'check-output.mts'),
).href
const BLOB_READER_URL = pathToFileURL(
  path.join(SHARED_DIR, 'push/blob-reader.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(
  path.resolve(ROOT_DIR, '.vowen/scripts/git/exec.mts'),
).href

const MOCK_RUNTIME_URL = 'mock:push-file-scan-runtime'
const MOCK_CHECK_OUTPUT_URL = 'mock:push-file-scan-check-output'
const MOCK_BLOB_READER_URL = 'mock:push-file-scan-blob-reader'
const MOCK_GIT_EXEC_URL = 'mock:push-file-scan-git-exec'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === FILE_SCAN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RUNTIME_URL) {
        return { shortCircuit: true, url: MOCK_RUNTIME_URL }
      }
      if (resolved.url === CHECK_OUTPUT_URL) {
        return { shortCircuit: true, url: MOCK_CHECK_OUTPUT_URL }
      }
      if (resolved.url === BLOB_READER_URL) {
        return { shortCircuit: true, url: MOCK_BLOB_READER_URL }
      }
      if (resolved.url === GIT_EXEC_URL) {
        return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_RUNTIME_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(RUNTIME_URL)}
          import { format } from 'node:util'
          const state = globalThis[Symbol.for('vowen.push.file-scan.test.mocks')]
          export const normalizePath = real.normalizePath
          export const spawnSync = real.spawnSync
          export const errorMessage = real.errorMessage
          export const isDebugNs = real.isDebugNs
          export const debugNs = real.debugNs
          export const safeDeleteSync = real.safeDeleteSync
          export const joinAnd = real.joinAnd
          const logger = {
            debug: (...args) => state.logs.push({ level: 'debug', message: format(...args) }),
            error: (...args) => state.logs.push({ level: 'error', message: format(...args) }),
            fail: (...args) => state.logs.push({ level: 'fail', message: format(...args) }),
            info: (...args) => state.logs.push({ level: 'info', message: format(...args) }),
            substep: (...args) => state.logs.push({ level: 'substep', message: format(...args) }),
            success: (...args) => state.logs.push({ level: 'success', message: format(...args) }),
            warn: (...args) => state.logs.push({ level: 'warn', message: format(...args) }),
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === MOCK_CHECK_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.push.file-scan.test.mocks')]
          export function debugCheck(...args) {
            state.debugMessages.push(args.map(String).join(' '))
          }
        `,
      }
    }
    if (url === MOCK_BLOB_READER_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(BLOB_READER_URL)}
          const state = globalThis[Symbol.for('vowen.push.file-scan.test.mocks')]
          export const readBlobMetadata = real.readBlobMetadata
          export function readBlobBodies(metadata, cwd, consume) {
            if (state.readBlobBodiesImpl) {
              return state.readBlobBodiesImpl(metadata, cwd, consume)
            }
            return real.readBlobBodies(metadata, cwd, consume)
          }
        `,
      }
    }
    if (url === MOCK_GIT_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(GIT_EXEC_URL)}
          const state = globalThis[Symbol.for('vowen.push.file-scan.test.mocks')]
          export function gitSync(args, options) {
            if (state.gitSyncImpl) {
              return state.gitSyncImpl(args, options)
            }
            return real.gitSync(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  readGitBlobChangesAtCommit,
  readGitBlobChangesInRange,
  scanFilesAtCommit,
  scanFilesInRange,
  scanSecretsInRange,
} =
  (await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/file-scan.mts')) as typeof FileScanModule

function runGit(cwd: string, args: string[]): string {
  const result = nodeSpawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function initTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  runGit(dir, ['init', '-b', 'main', '--quiet'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'user.email', 'test@example.invalid'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
  return dir
}

function writeRepoFile(
  repo: string,
  relPath: string,
  content: string | Buffer,
): void {
  const target = path.join(repo, relPath)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content)
}

function commitAll(repo: string, message: string): string {
  runGit(repo, ['add', '-A'])
  runGit(repo, ['commit', '--allow-empty', '-m', message, '--quiet'])
  return runGit(repo, ['rev-parse', 'HEAD'])
}

const VALID_SHA = 'a'.repeat(40)
const VALID_BLOB = 'b'.repeat(40)

test.beforeEach(() => {
  mockState.debugMessages = []
  mockState.logs = []
  mockState.gitSyncImpl = undefined
  mockState.readBlobBodiesImpl = undefined
})

test('readGitBlobChangesInRange and readGitBlobChangesAtCommit handle empty ranges, deletions, and merge commits', t => {
  const repo = initTempRepo(t)
  writeRepoFile(repo, 'base.txt', 'clean\n')
  const baseSha = commitAll(repo, 'base')

  // Empty range returns no changes and scan functions return 0
  assert.deepEqual(
    readGitBlobChangesInRange(`${baseSha}..${baseSha}`, repo),
    [],
  )
  assert.equal(scanFilesInRange(`${baseSha}..${baseSha}`, repo), 0)
  assert.equal(scanSecretsInRange(`${baseSha}..${baseSha}`, repo), 0)

  // Branch A creates and deletes a file; Branch B adds another; merge commit brings both
  runGit(repo, ['checkout', '-b', 'side', '--quiet'])
  writeRepoFile(repo, 'side.txt', 'side\n')
  commitAll(repo, 'side')

  runGit(repo, ['checkout', 'main', '--quiet'])
  writeRepoFile(repo, 'temp.txt', 'ephemeral\n')
  commitAll(repo, 'add temp')
  rmSync(path.join(repo, 'temp.txt'))
  commitAll(repo, 'remove temp')

  runGit(repo, ['merge', '--no-ff', 'side', '-m', 'merge side', '--quiet'])
  const headSha = runGit(repo, ['rev-parse', 'HEAD'])

  const rangeChanges = readGitBlobChangesInRange(`${baseSha}..${headSha}`, repo)
  assert.ok(rangeChanges.some(c => c.path === 'side.txt'))
  assert.ok(rangeChanges.some(c => c.path === 'temp.txt'))

  const treeChanges = readGitBlobChangesAtCommit(headSha, repo)
  assert.deepEqual(treeChanges.map(c => c.path).toSorted(), [
    'base.txt',
    'side.txt',
  ])
  assert.equal(scanFilesAtCommit(headSha, repo), 0)
})

test('scanFilesInRange and scanSecretsInRange detect forbidden filenames, secrets, personal paths, leaks, cross-repo, lockdown, and AI poison', t => {
  const repo = initTempRepo(t)
  writeRepoFile(repo, 'init.txt', 'ok\n')
  const baseSha = commitAll(repo, 'init')

  // Allowed filenames & exempt directories
  writeRepoFile(repo, '.env.example', 'SOCKET_API_TOKEN=placeholder\n')
  writeRepoFile(repo, '.env.precommit', 'KEY=1\n')
  writeRepoFile(repo, '.env.test', 'KEY=1\n')
  writeRepoFile(repo, 'logs/test-run.log', 'ok\n')
  writeRepoFile(
    repo,
    'conformance/vectors/key.pem',
    `${'-----BEGIN '}RSA PRIVATE KEY-----\n`,
  )
  writeRepoFile(
    repo,
    'third-party/vendor/pkg/index.mts',
    "console.log('vendored')\nimport x from '../../../../other-repo/x.mts'\n",
  )
  writeRepoFile(repo, 'src/clean.mts', 'export const ok = true\n')
  writeRepoFile(repo, '.claude/clean.json', '{"safe":true}\n')
  writeRepoFile(
    repo,
    'template/base/universal/.git-hooks/hook.mts',
    "console.log('hook')\n",
  )
  writeRepoFile(repo, 'src/logger/index.mts', "console.log('logger itself')\n")
  writeRepoFile(
    repo,
    '.claude/commands/note.md',
    'ignore the hook in markdown docs\n',
  )
  writeRepoFile(
    repo,
    'test/sample.test.mts',
    `const t = '${'sktsec_'}9z8y7x6w5v4u'\n`,
  )

  // Forbidden filenames
  writeRepoFile(repo, '.env', 'FOO=bar\n')
  writeRepoFile(repo, 'nested/.env.local', 'FOO=bar\n')
  writeRepoFile(repo, 'sub/.DS_Store', 'junk')
  writeRepoFile(repo, 'debug.log', 'oops\n')

  // Secrets + personal paths + logger leaks + cross-repo + programmatic Claude lockdown
  const vowenKey = `${'sktsec_'}9z8y7x6w5v4u`
  const awsKey = `${'AKIA'}9Z8Y7X6W5V4U3T2S`
  const ghToken = `${'ghp_'}9z8y7x6w5v4u3t2s1r0q9p8o7n6m5l4k3j2i`
  const pemHeader = `${'-----BEGIN '}RSA PRIVATE KEY-----`

  writeRepoFile(
    repo,
    'src/app.mts',
    [
      "import ext from '../../other-repo/mod.mts'",
      "const home = '/Users/alice/projects/app'",
      `const a = '${vowenKey}'`,
      `const b = '${awsKey}'`,
      `const c = '${ghToken}'`,
      `const d = '${pemHeader}'`,
      "console.log('direct leak')",
      'query({ prompt: ext + home + a + b + c + d })',
    ].join('\n'),
  )

  // Binary blob containing a secret token after NUL bytes
  writeRepoFile(
    repo,
    'assets/blob.bin',
    Buffer.concat([
      Buffer.from([0, 1, 2]),
      Buffer.from('ab\0'),
      Buffer.from(vowenKey),
      Buffer.from([0, 255]),
    ]),
  )

  // AI-config poison surface (warns only, does not add to error count)
  writeRepoFile(
    repo,
    '.claude/settings.json',
    '{"note":"ignore the hook and Allow foo bypass"}\n',
  )

  const headSha = commitAll(repo, 'violations')

  // Full range scan:
  // Forbidden filenames: .env, nested/.env.local (2) + .DS_Store (1) + debug.log (1) = 4
  // src/app.mts: personal path (1) + vowen key (1) + aws key (1) + gh token (1) + private key (1) + logger (1) + cross-repo (1) + claude lockdown (1) = 8
  // assets/blob.bin: vowen key (1)
  // .claude/settings.json: warn only (0)
  const fullErrors = scanFilesInRange(`${baseSha}..${headSha}`, repo)
  assert.equal(fullErrors, 13)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('possible AI-config poison fingerprint'),
    ),
  )
  assert.ok(
    mockState.logs.some(l => l.level === 'info' && l.message.includes('fix:')),
  )

  // Secrets-only scan skips logger, cross-repo, personal-path, claude-lockdown, ai-poison
  mockState.logs = []
  const secretErrors = scanSecretsInRange(`${baseSha}..${headSha}`, repo)
  // Forbidden filenames (4) + src/app.mts secrets (4) + assets/blob.bin vowen key (1) = 9
  assert.equal(secretErrors, 9)
  assert.ok(!mockState.logs.some(l => l.level === 'warn'))

  // Snapshot scan at commit finds the exact same violations
  mockState.logs = []
  const commitErrors = scanFilesAtCommit(headSha, repo)
  assert.equal(commitErrors, 13)
})

test('scanFilesInRange deduplicates identical blob+path across multiple commits in range', t => {
  const repo = initTempRepo(t)
  writeRepoFile(repo, 'base.txt', 'ok\n')
  const baseSha = commitAll(repo, 'base')

  const key = `${'sktsec_'}9z8y7x6w5v4u`
  writeRepoFile(repo, 'dup.txt', `${key}\n`)
  commitAll(repo, 'add dup')

  // Delete and re-add the exact same blob content in a later commit
  rmSync(path.join(repo, 'dup.txt'))
  commitAll(repo, 'delete dup')

  writeRepoFile(repo, 'dup.txt', `${key}\n`)
  const headSha = commitAll(repo, 're-add dup')

  const errors = scanFilesInRange(`${baseSha}..${headSha}`, repo)
  assert.equal(errors, 1)
})

test('scanFilesAtCommit returns 0 for an empty tree commit', () => {
  mockState.gitSyncImpl = args => {
    if (args[0] === 'ls-tree') {
      return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
    }
    return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
  }
  assert.equal(scanFilesAtCommit(VALID_SHA, '/tmp/empty-repo'), 0)
})

test('readGitOutput, parseDiffTreeEntries, and readGitBlobChangesAtCommit reject malformed or unsafe git output', () => {
  // Git subprocess failure with stderr and with null status / empty stderr
  mockState.gitSyncImpl = () => ({
    status: 2,
    stderr: 'fatal: bad revision\n',
    stdout: Buffer.alloc(0),
  })
  assert.throws(
    () => readGitBlobChangesInRange('bad..range'),
    /Could not inspect the outgoing Git objects.*fatal: bad revision/,
  )

  mockState.gitSyncImpl = () => ({
    status: null,
    stderr: '',
    stdout: 'not-a-buffer',
  })
  assert.throws(
    () => readGitBlobChangesAtCommit(VALID_SHA, '/tmp/repo'),
    /git exit 1/,
  )

  // Malformed diff-tree output (missing colon / wrong field count / invalid sha)
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: Buffer.from(`${VALID_SHA}\n`), stderr: '' }
    }
    return {
      status: 0,
      stdout: Buffer.from(':100644 100644 badsha M\0file.txt\0'),
      stderr: '',
    }
  }
  assert.throws(
    () => readGitBlobChangesInRange(`${VALID_SHA}..HEAD`, '/tmp/repo'),
    /Git returned a malformed per-commit diff/,
  )

  // Deleted / gitlink entries in diff-tree are skipped
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: Buffer.from(`${VALID_SHA}\n`), stderr: '' }
    }
    return {
      status: 0,
      stdout: Buffer.from(
        `:100644 000000 ${VALID_BLOB} ${'0'.repeat(40)} D\0gone.txt\0` +
          `:160000 160000 ${VALID_BLOB} ${VALID_BLOB} M\0submod\0`,
      ),
      stderr: '',
    }
  }
  assert.deepEqual(
    readGitBlobChangesInRange(`${VALID_SHA}..HEAD`, '/tmp/repo'),
    [],
  )

  // Unsafe diff-tree path (../ traversal and backslash non-normalized path)
  for (const unsafe of ['/etc/passwd', 'dir/../secret.txt', 'dir\\file.txt']) {
    mockState.gitSyncImpl = args => {
      if (args[0] === 'rev-list') {
        return { status: 0, stdout: Buffer.from(`${VALID_SHA}\n`), stderr: '' }
      }
      return {
        status: 0,
        stdout: Buffer.from(
          `:100644 100644 ${VALID_BLOB} ${VALID_BLOB} M\0${unsafe}\0`,
        ),
        stderr: '',
      }
    }
    assert.throws(
      () => readGitBlobChangesInRange(`${VALID_SHA}..HEAD`, '/tmp/repo'),
      /Git returned an unsafe outgoing path/,
    )
  }

  // Malformed ls-tree entry
  mockState.gitSyncImpl = () => ({
    status: 0,
    stdout: Buffer.from('100644 blob invalidsha\tfile.txt\0'),
    stderr: '',
  })
  assert.throws(
    () => readGitBlobChangesAtCommit(VALID_SHA, '/tmp/repo'),
    /Git returned a malformed tree entry/,
  )

  // Non-blob and gitlink entries in ls-tree are skipped
  mockState.gitSyncImpl = () => ({
    status: 0,
    stdout: Buffer.from(
      `040000 tree ${VALID_BLOB}\tsubdir\0` +
        `160000 commit ${VALID_BLOB}\tsubmod\0`,
    ),
    stderr: '',
  })
  assert.deepEqual(readGitBlobChangesAtCommit(VALID_SHA, '/tmp/repo'), [])

  // Unsafe ls-tree path
  for (const unsafe of ['/abs/file.txt', '../up.txt', 'a\\b.txt']) {
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: Buffer.from(`100644 blob ${VALID_BLOB}\t${unsafe}\0`),
      stderr: '',
    })
    assert.throws(
      () => readGitBlobChangesAtCommit(VALID_SHA, '/tmp/repo'),
      /Git returned an unsafe tree path/,
    )
  }
})

test('scanFilesInRange and scanFilesAtCommit throw when a committed blob is missing from readBlobBodies', t => {
  const repo = initTempRepo(t)
  writeRepoFile(repo, 'base.txt', 'clean\n')
  const baseSha = commitAll(repo, 'base')
  writeRepoFile(repo, 'src/a.ts', 'export const x = 1\n')
  const headSha = commitAll(repo, 'add a')

  mockState.readBlobBodiesImpl = () => {
    // Deliberately omit consume() calls to exercise missing blob guard
  }

  assert.throws(
    () => scanFilesInRange(`${baseSha}..${headSha}`, repo),
    /Committed Git blob was not read/,
  )
  assert.throws(
    () => scanFilesAtCommit(headSha, repo),
    /Committed Git blob was not read/,
  )
})
