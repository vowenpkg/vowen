import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import * as realFsPromises from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, describe } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const STORAGE_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/auth/profile/storage.mts',
    import.meta.url,
  ),
)
const STORAGE_URL = pathToFileURL(STORAGE_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.auth.storage.fs')

interface FsPromisesMockState {
  lstat: typeof realFsPromises.lstat
  mkdir: typeof realFsPromises.mkdir
  open: typeof realFsPromises.open
}

const fsState: FsPromisesMockState = {
  lstat: realFsPromises.lstat,
  mkdir: realFsPromises.mkdir,
  open: realFsPromises.open,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = fsState

const FS_PROMISES_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
import * as real from 'node:fs/promises'
const state = globalThis[Symbol.for('vowen.test.auth.storage.fs')]
export const chmod = real.chmod
export const constants = real.constants
export const mkdtemp = real.mkdtemp
export const rename = real.rename
export const rm = real.rm
export const writeFile = real.writeFile
export function lstat(...args) {
  return state.lstat(...args)
}
export function mkdir(...args) {
  return state.mkdir(...args)
}
export function open(...args) {
  return state.open(...args)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === STORAGE_URL && specifier === 'node:fs/promises') {
      return { shortCircuit: true, url: FS_PROMISES_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
})

const {
  ensureCredentialPrivateDirectory,
  MAX_CREDENTIAL_METADATA_BYTES,
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadata,
  writeCredentialMetadataUnlocked,
} = await import('../../../../../.vowen/scripts/auth/profile/storage.mts')

function createTempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-storage-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

describe('credential profile storage', () => {
  test('writes, reads, and overwrites metadata with private permissions', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')
    const filename = path.join(stateRoot, 'nested', 'profile.json')

    assert.equal(
      await readCredentialMetadata(filename, { stateRoot }),
      undefined,
    )

    await writeCredentialMetadata(filename, { revision: 1 }, { stateRoot })
    assert.deepEqual(await readCredentialMetadata(filename, { stateRoot }), {
      revision: 1,
    })
    assert.equal(statSync(stateRoot).mode & 0o777, 0o700)
    assert.equal(statSync(path.dirname(filename)).mode & 0o777, 0o700)
    assert.equal(statSync(filename).mode & 0o777, 0o600)

    await writeCredentialMetadataUnlocked(
      filename,
      { revision: 2 },
      { stateRoot },
    )
    assert.deepEqual(await readCredentialMetadata(filename, { stateRoot }), {
      revision: 2,
    })

    // Reading non-existent file inside existing safe directories returns undefined.
    assert.equal(
      await readCredentialMetadata(
        path.join(stateRoot, 'nested', 'missing.json'),
        {
          stateRoot,
        },
      ),
      undefined,
    )
  })

  test('uses VOWEN_STATE_DIR default stateRoot when options are omitted', async t => {
    const tmp = createTempRoot(t)
    const prevStateDir = process.env['VOWEN_STATE_DIR']
    process.env['VOWEN_STATE_DIR'] = tmp
    try {
      const credentialsDir = path.join(tmp, 'credentials')
      const profileFile = path.join(credentialsDir, 'profile.json')

      await ensureCredentialPrivateDirectory(credentialsDir)
      await writeCredentialMetadataUnlocked(profileFile, {
        defaultUnlocked: true,
      })
      assert.deepEqual(await readCredentialMetadata(profileFile), {
        defaultUnlocked: true,
      })
      await writeCredentialMetadata(profileFile, { defaultLocked: true })
      assert.deepEqual(await readCredentialMetadata(profileFile), {
        defaultLocked: true,
      })
      const lockResult = await withCredentialMetadataLock(
        profileFile,
        async () => {
          assert.equal(existsSync(`${profileFile}.lock`), true)
          return 'ok'
        },
      )
      assert.equal(lockResult, 'ok')
      assert.equal(existsSync(`${profileFile}.lock`), false)
    } finally {
      if (prevStateDir === undefined) {
        delete process.env['VOWEN_STATE_DIR']
      } else {
        process.env['VOWEN_STATE_DIR'] = prevStateDir
      }
    }
  })

  test('rejects paths outside or equal to stateRoot', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')

    await assert.rejects(
      () => readCredentialMetadata(stateRoot, { stateRoot }),
      /Credential metadata path is invalid/,
    )
    await assert.rejects(
      () =>
        readCredentialMetadata(path.join(tmp, 'outside.json'), { stateRoot }),
      /Credential metadata path is invalid/,
    )
    await assert.rejects(
      () =>
        ensureCredentialPrivateDirectory(path.join(tmp, 'outside-dir'), {
          stateRoot,
        }),
      /Credential metadata path is invalid/,
    )
    await assert.rejects(
      () =>
        writeCredentialMetadataUnlocked(
          path.join(stateRoot, '..', 'escape.json'),
          { ok: false },
          { stateRoot },
        ),
      /Credential metadata path is invalid/,
    )
  })

  test('rejects unsafe directory types, permissions, owners, and unreadable parents', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')
    mkdirSync(stateRoot, { mode: 0o700 })

    // File at directory path during read
    const fileAsDir = path.join(stateRoot, 'file-dir')
    writeFileSync(fileAsDir, 'not-a-dir', { mode: 0o600 })
    await assert.rejects(
      () =>
        readCredentialMetadata(path.join(fileAsDir, 'profile.json'), {
          stateRoot,
        }),
      /Credential metadata directory is unsafe/,
    )

    // Symlink at directory path during ensureCredentialPrivateDirectory and read
    const realDir = path.join(tmp, 'real-dir')
    mkdirSync(realDir, { mode: 0o700 })
    const symlinkDir = path.join(stateRoot, 'sym-dir')
    symlinkSync(realDir, symlinkDir)
    await assert.rejects(
      () => ensureCredentialPrivateDirectory(symlinkDir, { stateRoot }),
      /Credential metadata directory is unsafe/,
    )
    await assert.rejects(
      () =>
        readCredentialMetadata(path.join(symlinkDir, 'profile.json'), {
          stateRoot,
        }),
      /Credential metadata directory is unsafe/,
    )

    // Unsafe directory permissions (group/other accessible)
    const openDir = path.join(stateRoot, 'open-dir')
    mkdirSync(openDir, { mode: 0o755 })
    chmodSync(openDir, 0o755)
    await assert.rejects(
      () =>
        readCredentialMetadata(path.join(openDir, 'profile.json'), {
          stateRoot,
        }),
      /metadata directory permissions are unsafe/,
    )
    await assert.rejects(
      () => ensureCredentialPrivateDirectory(openDir, { stateRoot }),
      /metadata directory permissions are unsafe/,
    )

    // Non-ENOENT error from lstat on subdirectory when parent is 0o000
    const lockedParent = path.join(stateRoot, 'locked-parent')
    const nestedDir = path.join(lockedParent, 'nested')
    mkdirSync(nestedDir, { mode: 0o700, recursive: true })
    chmodSync(lockedParent, 0o000)
    try {
      await assert.rejects(
        () =>
          readCredentialMetadata(path.join(nestedDir, 'profile.json'), {
            stateRoot,
          }),
        { code: 'EACCES' },
      )
      await assert.rejects(
        () => ensureCredentialPrivateDirectory(nestedDir, { stateRoot }),
        { code: 'EACCES' },
      )
    } finally {
      chmodSync(lockedParent, 0o700)
    }
  })

  test('rejects unsafe files, permissions, owners, unreadable files, and oversized metadata', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')
    mkdirSync(stateRoot, { mode: 0o700 })

    // Directory at metadata file path
    const dirAsFile = path.join(stateRoot, 'dir-as-file.json')
    mkdirSync(dirAsFile, { mode: 0o700 })
    await assert.rejects(
      () => readCredentialMetadata(dirAsFile, { stateRoot }),
      /metadata is unsafe/,
    )
    await assert.rejects(
      () => writeCredentialMetadataUnlocked(dirAsFile, { a: 1 }, { stateRoot }),
      /metadata is unsafe/,
    )

    // Symlink at metadata file path
    const targetFile = path.join(tmp, 'target.json')
    writeFileSync(targetFile, '{}', { mode: 0o600 })
    const symlinkFile = path.join(stateRoot, 'sym.json')
    symlinkSync(targetFile, symlinkFile)
    await assert.rejects(
      () => readCredentialMetadata(symlinkFile, { stateRoot }),
      /metadata is unsafe/,
    )

    // Unsafe file permissions
    const worldReadable = path.join(stateRoot, 'public.json')
    writeFileSync(worldReadable, '{}', { mode: 0o644 })
    chmodSync(worldReadable, 0o644)
    await assert.rejects(
      () => readCredentialMetadata(worldReadable, { stateRoot }),
      /metadata permissions are unsafe/,
    )

    // Oversized file on read and write
    const oversized = path.join(stateRoot, 'oversized.json')
    writeFileSync(
      oversized,
      JSON.stringify({ data: 'x'.repeat(MAX_CREDENTIAL_METADATA_BYTES) }),
      { mode: 0o600 },
    )
    await assert.rejects(
      () => readCredentialMetadata(oversized, { stateRoot }),
      /Credential metadata is too large/,
    )
    await assert.rejects(
      () =>
        writeCredentialMetadataUnlocked(
          path.join(stateRoot, 'new-big.json'),
          { data: 'x'.repeat(MAX_CREDENTIAL_METADATA_BYTES) },
          { stateRoot },
        ),
      /Credential metadata is too large/,
    )

    // Owner mismatch via process.getuid mock
    const validFile = path.join(stateRoot, 'valid.json')
    writeFileSync(validFile, '{"ok":true}', { mode: 0o600 })
    t.mock.method(process, 'getuid', () => 999_999)
    await assert.rejects(
      () => readCredentialMetadata(validFile, { stateRoot }),
      /owner is unsafe/,
    )
    t.mock.reset()

    // Non-ENOENT lstat error on filename during read and writeUnlocked
    const unreadableDir = path.join(stateRoot, 'unreadable')
    mkdirSync(unreadableDir, { mode: 0o700 })
    chmodSync(unreadableDir, 0o000)
    try {
      await assert.rejects(
        () =>
          readCredentialMetadata(path.join(unreadableDir, 'file.json'), {
            stateRoot,
          }),
        { code: 'EACCES' },
      )
      await assert.rejects(
        () =>
          writeCredentialMetadataUnlocked(
            path.join(unreadableDir, 'file.json'),
            { a: 1 },
            { stateRoot },
          ),
        { code: 'EACCES' },
      )
    } finally {
      chmodSync(unreadableDir, 0o700)
    }

    // mkdir non-EEXIST failure in ensureCredentialPrivateDirectoryAt
    const readOnlyDir = path.join(stateRoot, 'readonly')
    mkdirSync(readOnlyDir, { mode: 0o500 })
    chmodSync(readOnlyDir, 0o500)
    try {
      await assert.rejects(
        () =>
          ensureCredentialPrivateDirectory(path.join(readOnlyDir, 'child'), {
            stateRoot,
          }),
        { code: 'EACCES' },
      )
    } finally {
      chmodSync(readOnlyDir, 0o700)
    }
  })

  test('handles lock contention, cleanup on failure, unsafe locks, timeout, and mkdir errors', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')
    const filename = path.join(stateRoot, 'profile.json')
    const lockPath = `${filename}.lock`

    await ensureCredentialPrivateDirectory(stateRoot, { stateRoot })

    // Lock is released even if operation throws
    await assert.rejects(
      () =>
        withCredentialMetadataLock(
          filename,
          async () => {
            throw new Error('operation boom')
          },
          { stateRoot },
        ),
      /operation boom/,
    )
    assert.equal(existsSync(lockPath), false)

    // Contention: existing lock removed asynchronously -> retry succeeds
    mkdirSync(lockPath, { mode: 0o700 })
    const timer = globalThis.setTimeout(() => {
      rmSync(lockPath, { recursive: true, force: true })
    }, 15)
    try {
      const acquired = await withCredentialMetadataLock(
        filename,
        async () => 'acquired-after-retry',
        { stateRoot },
      )
      assert.equal(acquired, 'acquired-after-retry')
      assert.equal(existsSync(lockPath), false)
    } finally {
      globalThis.clearTimeout(timer)
    }

    // Unsafe non-directory lock (regular file)
    writeFileSync(lockPath, 'unsafe', { mode: 0o600 })
    await assert.rejects(
      () =>
        withCredentialMetadataLock(filename, async () => 'never', {
          stateRoot,
        }),
      /Credential metadata lock is unsafe/,
    )
    rmSync(lockPath, { force: true })

    // Lock timeout via Date.now mock (first retry waits, second hits deadline)
    mkdirSync(lockPath, { mode: 0o700 })
    let nowCall = 0
    t.mock.method(Date, 'now', () => {
      nowCall += 1
      if (nowCall === 1) {
        return 1000
      }
      if (nowCall === 2) {
        return 1025
      }
      return 20_000
    })
    try {
      await assert.rejects(
        () =>
          withCredentialMetadataLock(filename, async () => 'never', {
            stateRoot,
          }),
        /Credential metadata lock is unavailable/,
      )
    } finally {
      t.mock.reset()
      rmSync(lockPath, { recursive: true, force: true })
    }

    // mkdir non-EEXIST error when directory is read-only (0o500)
    const roDir = path.join(stateRoot, 'ro-lock-dir')
    mkdirSync(roDir, { mode: 0o500 })
    chmodSync(roDir, 0o500)
    try {
      await assert.rejects(
        () =>
          withCredentialMetadataLock(
            path.join(roDir, 'profile.json'),
            async () => 'never',
            { stateRoot },
          ),
        { code: 'EACCES' },
      )
    } finally {
      chmodSync(roDir, 0o700)
    }
  })

  test('handles TOCTOU races on opened file size, lock disappearance/errors, and concurrent directory creation', async t => {
    const tmp = createTempRoot(t)
    const stateRoot = path.join(tmp, 'state')
    await ensureCredentialPrivateDirectory(stateRoot, { stateRoot })

    const restoreFsHooks = () => {
      fsState.lstat = realFsPromises.lstat
      fsState.mkdir = realFsPromises.mkdir
      fsState.open = realFsPromises.open
    }
    t.after(restoreFsHooks)

    // 1. TOCTOU: file grows past MAX_CREDENTIAL_METADATA_BYTES between lstat and open+fstat
    const smallFile = path.join(stateRoot, 'grew.json')
    writeFileSync(smallFile, '{}', { mode: 0o600 })
    let closed = false
    fsState.open = (async () => ({
      close: async () => {
        closed = true
      },
      stat: async () => ({
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o10_0600,
        size: MAX_CREDENTIAL_METADATA_BYTES + 1,
        uid: process.getuid?.() ?? 0,
      }),
    })) as unknown as typeof realFsPromises.open

    await assert.rejects(
      () => readCredentialMetadata(smallFile, { stateRoot }),
      /Credential metadata is too large/,
    )
    assert.equal(closed, true)
    restoreFsHooks()

    // 2. TOCTOU: lock disappears (ENOENT) or errors (EIO) between mkdir EEXIST and lstat(lockPath)
    const lockTarget = path.join(stateRoot, 'race-lock.json')
    const lockPath = `${lockTarget}.lock`
    let mkdirCalls = 0
    fsState.mkdir = (async (target, options) => {
      if (String(target) === lockPath && mkdirCalls === 0) {
        mkdirCalls += 1
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
      return realFsPromises.mkdir(target, options)
    }) as typeof realFsPromises.mkdir
    fsState.lstat = (async (target, options) => {
      if (String(target) === lockPath) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return realFsPromises.lstat(target, options)
    }) as typeof realFsPromises.lstat

    const retried = await withCredentialMetadataLock(
      lockTarget,
      async () => 'retried-enoent',
      { stateRoot },
    )
    assert.equal(retried, 'retried-enoent')
    restoreFsHooks()

    fsState.mkdir = (async target => {
      if (String(target) === lockPath) {
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
      return realFsPromises.mkdir(target)
    }) as typeof realFsPromises.mkdir
    fsState.lstat = (async (target, options) => {
      if (String(target) === lockPath) {
        throw Object.assign(new Error('io failure'), { code: 'EIO' })
      }
      return realFsPromises.lstat(target, options)
    }) as typeof realFsPromises.lstat

    await assert.rejects(
      () =>
        withCredentialMetadataLock(lockTarget, async () => 'never', {
          stateRoot,
        }),
      { code: 'EIO' },
    )
    restoreFsHooks()

    // 3. TOCTOU: ensureCredentialPrivateDirectoryAt encounters EEXIST after lstat returned ENOENT
    const raceDir = path.join(stateRoot, 'race-dir')
    let raceLstatCalls = 0
    fsState.lstat = (async (target, options) => {
      if (String(target) === raceDir && raceLstatCalls === 0) {
        raceLstatCalls += 1
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return realFsPromises.lstat(target, options)
    }) as typeof realFsPromises.lstat
    fsState.mkdir = (async (target, options) => {
      if (String(target) === raceDir) {
        await realFsPromises.mkdir(raceDir, { mode: 0o700 })
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
      return realFsPromises.mkdir(target, options)
    }) as typeof realFsPromises.mkdir

    await ensureCredentialPrivateDirectory(raceDir, { stateRoot })
    assert.equal(statSync(raceDir).isDirectory(), true)
    restoreFsHooks()

    // Same EEXIST race where the racing creator left a non-directory file
    const raceFileDir = path.join(stateRoot, 'race-file-dir')
    let fileDirLstatCalls = 0
    fsState.lstat = (async (target, options) => {
      if (String(target) === raceFileDir && fileDirLstatCalls === 0) {
        fileDirLstatCalls += 1
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      }
      return realFsPromises.lstat(target, options)
    }) as typeof realFsPromises.lstat
    fsState.mkdir = (async (target, options) => {
      if (String(target) === raceFileDir) {
        writeFileSync(raceFileDir, 'racer-file', { mode: 0o600 })
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      }
      return realFsPromises.mkdir(target, options)
    }) as typeof realFsPromises.mkdir

    await assert.rejects(
      () => ensureCredentialPrivateDirectory(raceFileDir, { stateRoot }),
      /Credential metadata directory is unsafe/,
    )
    restoreFsHooks()
  })
})
