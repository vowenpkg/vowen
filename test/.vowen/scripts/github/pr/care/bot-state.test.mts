import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface FsOverrides {
  open?: ((...args: unknown[]) => Promise<unknown>) | undefined
  readdir?: ((...args: unknown[]) => Promise<unknown>) | undefined
  readFile?: ((...args: unknown[]) => Promise<unknown>) | undefined
  stat?: ((...args: unknown[]) => Promise<unknown>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.botStateFsOverrides')
const fsOverrides: FsOverrides = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = fsOverrides

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:bot-state-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const overrides = globalThis[Symbol.for('vowen.test.botStateFsOverrides')]
          export const mkdir = (...args) => realFs.mkdir(...args)
          export const rename = (...args) => realFs.rename(...args)
          export const rm = (...args) => realFs.rm(...args)
          export const writeFile = (...args) => realFs.writeFile(...args)
          export const open = (...args) =>
            overrides.open ? overrides.open(...args) : realFs.open(...args)
          export const readdir = (...args) =>
            overrides.readdir ? overrides.readdir(...args) : realFs.readdir(...args)
          export const readFile = (...args) =>
            overrides.readFile ? overrides.readFile(...args) : realFs.readFile(...args)
          export const stat = (...args) =>
            overrides.stat ? overrides.stat(...args) : realFs.stat(...args)
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(
        '/.vowen/scripts/github/pr/care/bot-state.mts',
      ) &&
      specifier === 'node:fs/promises'
    ) {
      return { shortCircuit: true, url: 'mock:bot-state-fs-promises' }
    }
    return nextResolve(specifier, context)
  },
})

const previousXdgCacheHome = process.env['XDG_CACHE_HOME']
const tempCacheRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-bot-state-'))
process.env['XDG_CACHE_HOME'] = tempCacheRoot

const {
  acquireBotRequestLock,
  clearBotState,
  readBotState,
  removeBotState,
  writeBotState,
} =
  await import('../../../../../../.vowen/scripts/github/pr/care/bot-state.mts')

const stateDir = path.join(tempCacheRoot, 'vowen', 'pr-care')

function expectedStateFile(key: string): string {
  const digest = crypto.createHash('sha256').update(key).digest('hex')
  return path.join(stateDir, `${encodeURIComponent(key)}-${digest}.json`)
}

function expectedLockFile(identity: string): string {
  const digest = crypto.createHash('sha256').update(identity).digest('hex')
  return path.join(stateDir, `${digest}.lock`)
}

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const error = new Error(message) as NodeJS.ErrnoException
  error.code = code
  return error
}

test.after(() => {
  if (previousXdgCacheHome === undefined) {
    delete process.env['XDG_CACHE_HOME']
  } else {
    process.env['XDG_CACHE_HOME'] = previousXdgCacheHome
  }
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempCacheRoot, { recursive: true, force: true })
})

test('readBotState, writeBotState, and removeBotState round-trip and handle ENOENT', async t => {
  t.after(() => {
    fsOverrides.readFile = undefined
  })

  assert.equal(await readBotState('missing:key'), undefined)

  await writeBotState('alpha:1', '{"ok":true}')
  const value = await readBotState('alpha:1')
  assert.equal(value?.toString('utf8'), '{"ok":true}')

  const fileStat = await stat(expectedStateFile('alpha:1'))
  assert.equal(fileStat.mode & 0o777, 0o600)

  await removeBotState('alpha:1')
  assert.equal(await readBotState('alpha:1'), undefined)

  fsOverrides.readFile = async () => {
    throw makeErrno('EACCES', 'permission denied')
  }
  await assert.rejects(() => readBotState('alpha:1'), { code: 'EACCES' })
})

test('clearBotState handles missing dir, filters by encoded prefix, and rethrows non-ENOENT', async t => {
  t.after(() => {
    fsOverrides.readdir = undefined
  })

  rmSync(stateDir, { recursive: true, force: true })
  await clearBotState('prefix:')

  await writeBotState('prefix:one', '1')
  await writeBotState('prefix:two', '2')
  await writeBotState('other:three', '3')
  await writeFile(
    path.join(stateDir, `${encodeURIComponent('prefix:')}not-json.txt`),
    'keep',
    'utf8',
  )

  await clearBotState('prefix:')

  assert.equal(await readBotState('prefix:one'), undefined)
  assert.equal(await readBotState('prefix:two'), undefined)
  assert.equal((await readBotState('other:three'))?.toString('utf8'), '3')
  const nonJson = await readFile(
    path.join(stateDir, `${encodeURIComponent('prefix:')}not-json.txt`),
    'utf8',
  )
  assert.equal(nonJson, 'keep')

  fsOverrides.readdir = async () => {
    throw makeErrno('EIO', 'i/o failure')
  }
  await assert.rejects(() => clearBotState('prefix:'), { code: 'EIO' })
})

test('acquireBotRequestLock acquires, blocks active locks, recovers stale locks, and handles errors', async t => {
  t.after(() => {
    fsOverrides.open = undefined
    fsOverrides.stat = undefined
  })

  const release = await acquireBotRequestLock('lock-identity-1')
  await assert.rejects(() => acquireBotRequestLock('lock-identity-1'), {
    message: 'Bot request is already in progress.',
  })
  await release()

  const reacquired = await acquireBotRequestLock('lock-identity-1')
  await reacquired()

  // Stale lock (> 10 minutes old) is reclaimed and its new release cleans up.
  const staleIdentity = 'lock-identity-stale'
  const stalePath = expectedLockFile(staleIdentity)
  await writeFile(stalePath, '', 'utf8')
  const staleDate = new Date(Date.now() - 11 * 60 * 1000)
  utimesSync(stalePath, staleDate, staleDate)

  const staleRelease = await acquireBotRequestLock(staleIdentity)
  await staleRelease()
  await assert.rejects(() => stat(stalePath), { code: 'ENOENT' })

  // Non-EEXIST error from open is rethrown.
  fsOverrides.open = async () => {
    throw makeErrno('EACCES', 'cannot open lock')
  }
  await assert.rejects(() => acquireBotRequestLock('lock-error-open'), {
    code: 'EACCES',
  })

  // EEXIST followed by stat ENOENT falls through to in-progress error.
  fsOverrides.open = async () => {
    throw makeErrno('EEXIST', 'exists')
  }
  fsOverrides.stat = async () => {
    throw makeErrno('ENOENT', 'vanished')
  }
  await assert.rejects(() => acquireBotRequestLock('lock-vanished'), {
    message: 'Bot request is already in progress.',
  })

  // EEXIST followed by non-ENOENT stat error is rethrown.
  fsOverrides.stat = async () => {
    throw makeErrno('EIO', 'stat failed')
  }
  await assert.rejects(() => acquireBotRequestLock('lock-stat-error'), {
    code: 'EIO',
  })
})

test('falls back to os.homedir()/.cache when XDG_CACHE_HOME is unset', async t => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-bot-state-home-'))
  t.after(() => {
    rmSync(tempHome, { recursive: true, force: true })
  })

  const moduleUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../../../.vowen/scripts/github/pr/care/bot-state.mts',
        import.meta.url,
      ),
    ),
  ).href

  const script = `
    import { writeBotState } from ${JSON.stringify(moduleUrl)};
    await writeBotState('fallback:key', 'hello');
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: tempHome,
        USERPROFILE: tempHome,
        XDG_CACHE_HOME: '',
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)

  const expectedPath = path.join(
    tempHome,
    '.cache',
    'vowen',
    'pr-care',
    `${encodeURIComponent('fallback:key')}-${crypto.createHash('sha256').update('fallback:key').digest('hex')}.json`,
  )
  assert.equal(await readFile(expectedPath, 'utf8'), 'hello')
})
