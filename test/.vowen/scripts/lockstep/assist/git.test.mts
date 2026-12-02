import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface GitMockState {
  gitSync?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        error?: Error | undefined
        status: number | null
        stderr: string | Buffer
        stdout: string | Buffer
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.lockstep.assist.git.test.mocks')
const mockState: GitMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const ASSIST_GIT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/lockstep/assist/git.mts',
    import.meta.url,
  ),
)
const ASSIST_GIT_URL = pathToFileURL(ASSIST_GIT_PATH).href
const GIT_EXEC_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../../.vowen/scripts/git/exec.mts', import.meta.url),
  ),
).href
const MOCK_EXEC_URL = 'mock:lockstep-assist-git-exec'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ASSIST_GIT_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === GIT_EXEC_URL) {
        return { shortCircuit: true, url: MOCK_EXEC_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(GIT_EXEC_URL)}
          const state = globalThis[Symbol.for('vowen.lockstep.assist.git.test.mocks')]
          export function gitSync(args, options) {
            return state.gitSync ? state.gitSync(args, options) : real.gitSync(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const gitAssist =
  await import('../../../../../.vowen/scripts/lockstep/assist/git.mts')

function runGit(cwd: string, args: string[]): string {
  const result = nodeSpawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

test.beforeEach(() => {
  mockState.gitSync = undefined
})

test.after(() => {
  hooks.deregister()
})

test('readBlobBytes and readBlob read committed bytes and throw when missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-git-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  runGit(dir, ['init', '--quiet'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])

  mkdirSync(path.join(dir, 'src'), { recursive: true })
  const content = '  indented\n\tline2\n'
  writeFileSync(path.join(dir, 'src', 'sample.txt'), content, 'utf8')
  runGit(dir, ['add', 'src/sample.txt'])
  runGit(dir, ['commit', '--quiet', '-m', 'init'])
  const sha = runGit(dir, ['rev-parse', 'HEAD'])

  const bytes = gitAssist.readBlobBytes(dir, sha, 'src/sample.txt')
  assert.equal(Buffer.isBuffer(bytes), true)
  assert.deepEqual(bytes, Buffer.from(content, 'utf8'))
  assert.equal(gitAssist.readBlob(dir, sha, 'src/sample.txt'), content)

  assert.throws(
    () => gitAssist.readBlobBytes(dir, sha, 'src/missing.txt'),
    /Cannot read committed evidence: src\/missing\.txt/,
  )
})

test('readBlobBytes handles string stdout and spawn errors from gitSync', () => {
  mockState.gitSync = () => ({
    status: 0,
    stdout: 'string-blob-content',
    stderr: '',
  })
  assert.deepEqual(
    gitAssist.readBlobBytes('/tmp', 'abc', 'file.txt'),
    Buffer.from('string-blob-content'),
  )

  mockState.gitSync = () => ({
    error: new Error('git spawn error'),
    status: null,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  })
  assert.throws(
    () => gitAssist.readBlobBytes('/tmp', 'abc', 'file.txt'),
    /git spawn error/,
  )
})
