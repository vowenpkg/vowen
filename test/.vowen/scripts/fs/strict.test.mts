import assert from 'node:assert/strict'
import * as realFs from 'node:fs'
import type * as realFsPromises from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STRICT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fs/strict.mts', import.meta.url),
)
const STRICT_URL = pathToFileURL(STRICT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fs.strict.mocks')

interface StrictFsMockState {
  rmHandler:
    | ((
        target: Parameters<typeof realFsPromises.rm>[0],
        options?: Parameters<typeof realFsPromises.rm>[1],
      ) => Promise<void>)
    | undefined
  rmSyncHandler:
    | ((
        target: Parameters<typeof realFs.rmSync>[0],
        options?: Parameters<typeof realFs.rmSync>[1],
      ) => void)
    | undefined
}

const mockState: StrictFsMockState = {
  rmHandler: undefined,
  rmSyncHandler: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.fs.strict.mocks')]
export function existsSync(target) {
  return realFs.existsSync(target)
}
export function rmSync(target, options) {
  if (state.rmSyncHandler) {
    return state.rmSyncHandler(target, options)
  }
  return realFs.rmSync(target, options)
}
`)

const FS_PROMISES_MOCK_URL = inlineModule(`
import * as realFsPromises from 'node:fs/promises'
const state = globalThis[Symbol.for('vowen.test.fs.strict.mocks')]
export function rm(target, options) {
  if (state.rmHandler) {
    return state.rmHandler(target, options)
  }
  return realFsPromises.rm(target, options)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STRICT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: FS_PROMISES_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const {
  assertDeletableTarget,
  deleteRefusalReason,
  deleteTargetContainsPath,
  enclosingCheckoutRoot,
  sessionCheckoutRoots,
  strictDelete,
  strictDeleteSync,
} = await import('../../../../.vowen/scripts/fs/strict.mts')
const { REPO_ROOT } = await import('../../../../.vowen/scripts/paths.mts')

function setClaudeProjectDir(
  t: test.TestContext,
  value: string | undefined,
): void {
  const prev = process.env['CLAUDE_PROJECT_DIR']
  if (value === undefined) {
    delete process.env['CLAUDE_PROJECT_DIR']
  } else {
    process.env['CLAUDE_PROJECT_DIR'] = value
  }
  t.after(() => {
    if (prev === undefined) {
      delete process.env['CLAUDE_PROJECT_DIR']
    } else {
      process.env['CLAUDE_PROJECT_DIR'] = prev
    }
  })
}

test('enclosingCheckoutRoot walks up to .git or returns undefined', t => {
  const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'vowen-strict-root-'))
  t.after(() => {
    realFs.rmSync(root, { recursive: true, force: true })
  })

  const repoDir = path.join(root, 'repo')
  const nestedDir = path.join(repoDir, 'a', 'b')
  realFs.mkdirSync(path.join(repoDir, '.git'), { recursive: true })
  realFs.mkdirSync(nestedDir, { recursive: true })

  assert.equal(enclosingCheckoutRoot(nestedDir), repoDir)
  assert.equal(enclosingCheckoutRoot(repoDir), repoDir)
  assert.equal(enclosingCheckoutRoot(root), undefined)
})

test('sessionCheckoutRoots reads CLAUDE_PROJECT_DIR safely and always includes REPO_ROOT', t => {
  const root = realFs.mkdtempSync(
    path.join(os.tmpdir(), 'vowen-strict-session-'),
  )
  t.after(() => {
    realFs.rmSync(root, { recursive: true, force: true })
  })

  setClaudeProjectDir(t, undefined)
  const baseRoots = sessionCheckoutRoots()
  assert.ok(baseRoots.includes(REPO_ROOT))

  // Blank value is ignored.
  setClaudeProjectDir(t, '   ')
  assert.deepEqual(sessionCheckoutRoots(), baseRoots)

  // Non-git directory is ignored.
  setClaudeProjectDir(t, root)
  assert.deepEqual(sessionCheckoutRoots(), baseRoots)

  // Git directory adds the enclosing checkout root.
  const extraRepo = path.join(root, 'extra-repo')
  const extraSub = path.join(extraRepo, 'sub')
  realFs.mkdirSync(path.join(extraRepo, '.git'), { recursive: true })
  realFs.mkdirSync(extraSub, { recursive: true })
  setClaudeProjectDir(t, extraSub)
  const withExtra = sessionCheckoutRoots()
  assert.ok(withExtra.includes(extraRepo))
  assert.ok(withExtra.includes(REPO_ROOT))
})

test('deleteTargetContainsPath handles containment, siblings, and custom path API', () => {
  assert.equal(deleteTargetContainsPath('/a/b', '/a/b/c'), true)
  assert.equal(deleteTargetContainsPath('/a/b', '/a/b'), true)
  assert.equal(deleteTargetContainsPath('/a/b', '/a/other'), false)
  assert.equal(deleteTargetContainsPath('/a/b/c', '/a/b'), false)

  // Cross-drive simulated via custom path helper where relative() returns an absolute path.
  assert.equal(
    deleteTargetContainsPath('C:\\repo', 'D:\\other', {
      path: {
        isAbsolute: value => value.includes(':'),
        relative: (_from, to) => to,
      },
    }),
    false,
  )
})

test('deleteRefusalReason and assertDeletableTarget enforce every refusal and allow safe descendants', t => {
  const root = realFs.mkdtempSync(
    path.join(os.tmpdir(), 'vowen-strict-refusal-'),
  )
  t.after(() => {
    realFs.rmSync(root, { recursive: true, force: true })
  })

  const baseParent = path.join(root, 'base-parent')
  const base = path.join(baseParent, 'base')
  const child = path.join(base, 'child')
  const subRepo = path.join(base, 'sub-repo')
  realFs.mkdirSync(child, { recursive: true })
  realFs.mkdirSync(path.join(subRepo, '.git'), { recursive: true })

  const sessionRepo = path.join(root, 'session-holder', 'repo')
  realFs.mkdirSync(path.join(sessionRepo, '.git'), { recursive: true })
  setClaudeProjectDir(t, sessionRepo)

  // Empty / non-string / dot / filesystem root.
  assert.match(deleteRefusalReason('', { base })!, /target is empty/)
  assert.match(deleteRefusalReason('   ', { base })!, /target is empty/)
  assert.match(
    deleteRefusalReason(null as unknown as string, { base })!,
    /target is empty/,
  )
  assert.match(deleteRefusalReason('.', { base })!, /target is "\."/)
  assert.match(deleteRefusalReason(' .. ', { base })!, /target is "\.\."/)
  const fsRoot = path.parse(path.resolve(base)).root
  assert.match(deleteRefusalReason(fsRoot, { base })!, /filesystem root/)

  // Live session checkout root and ancestor of live session checkout root.
  assert.match(
    deleteRefusalReason(sessionRepo, { base })!,
    /live session's checkout root/,
  )
  assert.match(
    deleteRefusalReason(path.dirname(sessionRepo), { base })!,
    /contains a live session's checkout root/,
  )

  // Base directory itself and ancestor of base directory.
  assert.match(
    deleteRefusalReason(base, { base })!,
    /resolves to the base directory itself/,
  )
  assert.match(
    deleteRefusalReason(baseParent, { base })!,
    /ancestor of the base directory/,
  )

  // Default base uses REPO_ROOT.
  assert.match(
    deleteRefusalReason(path.join(REPO_ROOT, '..'))!,
    /live session's checkout root/,
  )

  // Target containing .git.
  assert.match(
    deleteRefusalReason(subRepo, { base })!,
    /repository root — it holds \.git/,
  )

  // Safe descendant passes.
  assert.equal(deleteRefusalReason(child, { base }), undefined)
  assert.doesNotThrow(() => assertDeletableTarget(child, { base }))

  // assertDeletableTarget includes custom and default `where`.
  assert.throws(
    () => assertDeletableTarget('', { base }),
    /Where: a guarded safeDelete call site/,
  )
  assert.throws(
    () => assertDeletableTarget('', { base, where: 'custom-fixer' }),
    /Where: custom-fixer/,
  )
})

test('strictDelete and strictDeleteSync validate cwd, allowed base, delete files, and retry on transient errors', async t => {
  const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'vowen-strict-del-'))
  t.after(() => {
    mockState.rmHandler = undefined
    mockState.rmSyncHandler = undefined
    realFs.rmSync(root, { recursive: true, force: true })
  })

  const base = path.join(root, 'base')
  const outside = path.join(root, 'outside')
  const targetA = path.join(base, 'a')
  const targetB = path.join(base, 'b')
  realFs.mkdirSync(targetA, { recursive: true })
  realFs.mkdirSync(targetB, { recursive: true })
  realFs.mkdirSync(outside, { recursive: true })
  realFs.writeFileSync(path.join(targetA, 'f.txt'), 'a', 'utf8')
  realFs.writeFileSync(path.join(targetB, 'f.txt'), 'b', 'utf8')

  // Outside allowed base directory.
  await assert.rejects(
    () => strictDelete(outside, { base }),
    /Refusing to delete outside allowed directories/,
  )
  assert.throws(
    () => strictDeleteSync(outside, { base }),
    /Refusing to delete outside allowed directories/,
  )

  // CWD or ancestor of CWD check (simulated by mocking 0-arg path.resolve() for cwd).
  const cwdBase = path.join(root, 'cwd-base')
  const cwdTarget = path.join(cwdBase, 'work')
  const fakeCwd = path.join(cwdTarget, 'nested')
  realFs.mkdirSync(fakeCwd, { recursive: true })
  const origResolve = path.resolve
  const resolveMock = t.mock.method(path, 'resolve', (...args: string[]) =>
    args.length === 0 ? fakeCwd : origResolve(...args),
  )

  await assert.rejects(
    () => strictDelete(cwdTarget, { base: cwdBase }),
    /Refusing to delete the current working directory or an ancestor/,
  )
  assert.throws(
    () => strictDeleteSync(cwdTarget, { base: cwdBase }),
    /Refusing to delete the current working directory or an ancestor/,
  )
  resolveMock.mock.restore()

  // Real deletion succeeds on first attempt.
  await strictDelete(targetA, { base })
  assert.equal(realFs.existsSync(targetA), false)

  strictDeleteSync(targetB, { base })
  assert.equal(realFs.existsSync(targetB), false)

  // Retry succeeds after transient failures, and rethrows after 3 failed retries.
  t.mock.method(globalThis, 'setTimeout', ((fn: () => void) => {
    fn()
    return 0 as unknown as NodeJS.Timeout
  }) as typeof setTimeout)
  t.mock.method(Atomics, 'wait', () => 'ok')

  const retryAsyncTarget = path.join(base, 'retry-async')
  let asyncAttempts = 0
  mockState.rmHandler = async () => {
    asyncAttempts += 1
    if (asyncAttempts < 3) {
      throw new Error('EBUSY async')
    }
  }
  await strictDelete(retryAsyncTarget, { base })
  assert.equal(asyncAttempts, 3)

  mockState.rmHandler = async () => {
    throw new Error('permanent async failure')
  }
  await assert.rejects(
    () => strictDelete(retryAsyncTarget, { base }),
    /permanent async failure/,
  )

  const retrySyncTarget = path.join(base, 'retry-sync')
  let syncAttempts = 0
  mockState.rmSyncHandler = () => {
    syncAttempts += 1
    if (syncAttempts < 3) {
      throw new Error('EBUSY sync')
    }
  }
  strictDeleteSync(retrySyncTarget, { base })
  assert.equal(syncAttempts, 3)

  mockState.rmSyncHandler = () => {
    throw new Error('permanent sync failure')
  }
  assert.throws(
    () => strictDeleteSync(retrySyncTarget, { base }),
    /permanent sync failure/,
  )
})
