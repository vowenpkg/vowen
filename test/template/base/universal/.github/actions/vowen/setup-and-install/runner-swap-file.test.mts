import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import * as realFsPromises from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

const FS_MOCK_KEY = Symbol.for('vowen.test.runnerSwapFsMock')

interface FsMockController {
  open?: typeof realFsPromises.open
  statfs?: typeof realFsPromises.statfs
}

function setFsMock(mock: FsMockController | undefined): void {
  const store = globalThis as Record<symbol, FsMockController | undefined>
  if (mock) {
    store[FS_MOCK_KEY] = mock
  } else {
    delete store[FS_MOCK_KEY]
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/runner-swap-file.mts') &&
      specifier === 'node:fs/promises'
    ) {
      return {
        shortCircuit: true,
        url: 'vowen-mock:runner-swap-fs-promises',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'vowen-mock:runner-swap-fs-promises') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realFs from 'node:fs/promises'
          const key = Symbol.for('vowen.test.runnerSwapFsMock')
          function ctrl() {
            return globalThis[key] ?? {}
          }
          export const lstat = (...args) => realFs.lstat(...args)
          export const mkdtemp = (...args) => realFs.mkdtemp(...args)
          export const open = (...args) => (ctrl().open ? ctrl().open(...args) : realFs.open(...args))
          export const realpath = (...args) => realFs.realpath(...args)
          export const rmdir = (...args) => realFs.rmdir(...args)
          export const statfs = (...args) => (ctrl().statfs ? ctrl().statfs(...args) : realFs.statfs(...args))
          export const unlink = (...args) => realFs.unlink(...args)
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  RUNNER_SWAP_HEADER_ALLOWANCE,
  RUNNER_SWAP_LIMIT,
  createRunnerResourceStorage,
  createRunnerSwap,
  refuseRunnerResource,
  validateRunnerSwap,
} =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/runner-swap-file.mts')

describe('runner-swap-file.mts', () => {
  it('exposes bounds and formats refusal messages', () => {
    assert.equal(RUNNER_SWAP_HEADER_ALLOWANCE, 65_536)
    assert.equal(RUNNER_SWAP_LIMIT, 8 * 1024 ** 3)
    assert.throws(
      () => refuseRunnerResource('test reason'),
      /Runner resource preparation failed\. Where: hosted Linux setup\. Saw test reason; wanted verified memory and swap capacity\./u,
    )
  })

  it('rejects invalid allocation sizes and privileged uid in createRunnerSwap', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-swap-invalid-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    for (const badBytes of [
      -1,
      0,
      RUNNER_SWAP_HEADER_ALLOWANCE - 1,
      RUNNER_SWAP_LIMIT + 1,
      65_536.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      await assert.rejects(
        () => createRunnerSwap(badBytes, undefined, dir),
        /Saw invalid swap allocation size/u,
      )
    }

    const origGetuid = process.getuid
    t.after(() => {
      process.getuid = origGetuid
    })
    process.getuid = () => 0
    await assert.rejects(
      () => createRunnerSwap(RUNNER_SWAP_HEADER_ALLOWANCE, undefined, dir),
      /Saw privileged allocation identity/u,
    )
  })

  it('creates and validates an owned swap file', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-swap-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const swap = await createRunnerSwap(
      RUNNER_SWAP_HEADER_ALLOWANCE,
      undefined,
      dir,
    )
    assert.equal(swap.bytes, RUNNER_SWAP_HEADER_ALLOWANCE)
    assert.equal(path.dirname(swap.path), swap.directory)
    assert.equal(existsSync(swap.path), true)
    await validateRunnerSwap(swap)
  })

  it('validates all ownership, permission, path, and stat invariants in validateRunnerSwap', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-swap-validate-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const swap = await createRunnerSwap(
      RUNNER_SWAP_HEADER_ALLOWANCE,
      undefined,
      dir,
    )

    // Wrong file mode
    chmodSync(swap.path, 0o644)
    await assert.rejects(
      () => validateRunnerSwap(swap),
      /Saw unsafe owned swap file/u,
    )
    chmodSync(swap.path, 0o600)

    // Wrong directory mode
    chmodSync(swap.directory, 0o755)
    await assert.rejects(
      () => validateRunnerSwap(swap),
      /Saw unsafe owned swap file/u,
    )
    chmodSync(swap.directory, 0o700)

    // Extra hard link (nlink !== 1)
    const hardlink = path.join(dir, 'hardlink')
    linkSync(swap.path, hardlink)
    await assert.rejects(
      () => validateRunnerSwap(swap),
      /Saw unsafe owned swap file/u,
    )
    rmSync(hardlink)

    // Wrong device, inode, or byte count
    await assert.rejects(
      () => validateRunnerSwap({ ...swap, device: swap.device + 1 }),
      /Saw unsafe owned swap file/u,
    )
    await assert.rejects(
      () => validateRunnerSwap({ ...swap, inode: swap.inode + 1 }),
      /Saw unsafe owned swap file/u,
    )
    await assert.rejects(
      () => validateRunnerSwap({ ...swap, bytes: swap.bytes + 1 }),
      /Saw unsafe owned swap file/u,
    )

    // Sparse file where blocks * 512 < file.size
    const sparseDir = path.join(dir, 'sparse-dir')
    mkdirSync(sparseDir, { mode: 0o700 })
    const sparsePath = path.join(sparseDir, 'swapfile')
    writeFileSync(sparsePath, '')
    truncateSync(sparsePath, 1024 * 1024)
    chmodSync(sparsePath, 0o600)
    const sparseStat = await realFsPromises.lstat(sparsePath)
    const sparseRealDir = await realFsPromises.realpath(sparseDir)
    await assert.rejects(
      () =>
        validateRunnerSwap({
          path: sparsePath,
          directory: sparseRealDir,
          device: sparseStat.dev,
          inode: sparseStat.ino,
          bytes: 1024 * 1024,
        }),
      /Saw unsafe owned swap file/u,
    )

    // Symlinked directory fails realpath(directory) === directory
    const linkDir = path.join(dir, 'link-dir')
    symlinkSync(swap.directory, linkDir)
    await assert.rejects(
      () =>
        validateRunnerSwap({
          ...swap,
          directory: linkDir,
        }),
      /Saw unsafe owned swap file/u,
    )

    // Mismatched dirname(swap.path) !== swap.directory
    const otherDir = path.join(dir, 'other-dir')
    mkdirSync(otherDir, { mode: 0o700 })
    const otherRealDir = await realFsPromises.realpath(otherDir)
    await assert.rejects(
      () =>
        validateRunnerSwap({
          ...swap,
          directory: otherRealDir,
        }),
      /Saw unsafe owned swap file/u,
    )

    // Missing / non-directory / uid === 0 / uid === undefined
    const notADir = path.join(dir, 'not-a-dir')
    writeFileSync(notADir, 'x')
    await assert.rejects(
      () => validateRunnerSwap({ ...swap, directory: notADir }),
      /Saw unsafe owned swap file/u,
    )

    const origGetuid = process.getuid
    t.after(() => {
      process.getuid = origGetuid
    })
    process.getuid = () => 0
    await assert.rejects(
      () => validateRunnerSwap(swap),
      /Saw unsafe owned swap file/u,
    )
    process.getuid = undefined
    await assert.rejects(
      () => validateRunnerSwap(swap),
      /Saw unsafe owned swap file/u,
    )
  })

  it('cleans up and refuses on deadline expiration, zero-byte write, open error, and unsafe cleanup', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-swap-fail-'))
    t.after(() => {
      setFsMock(undefined)
      rmSync(dir, { recursive: true, force: true })
    })

    // 1. Deadline expired inside write loop (before write)
    let ticks = 0
    await assert.rejects(
      () =>
        createRunnerSwap(
          RUNNER_SWAP_HEADER_ALLOWANCE,
          () => {
            ticks += 1
            return ticks === 1 ? 0 : 200_000
          },
          dir,
        ),
      /Saw failed unprivileged swap allocation/u,
    )
    assert.deepEqual(readdirSync(dir), [])

    // 2. Deadline expired right after descriptor.sync()
    let syncTicks = 0
    await assert.rejects(
      () =>
        createRunnerSwap(
          RUNNER_SWAP_HEADER_ALLOWANCE,
          () => {
            syncTicks += 1
            return syncTicks <= 2 ? 0 : 200_000
          },
          dir,
        ),
      /Saw failed unprivileged swap allocation/u,
    )
    assert.deepEqual(readdirSync(dir), [])

    // 3. Zero-byte write (!result.bytesWritten)
    setFsMock({
      open: async (...args) => {
        const handle = await realFsPromises.open(...args)
        const wrapped = Object.create(handle) as realFsPromises.FileHandle
        wrapped.write = (async () => ({
          bytesWritten: 0,
          buffer: Buffer.alloc(0),
        })) as unknown as realFsPromises.FileHandle['write']
        wrapped.stat = () => handle.stat()
        wrapped.close = () => handle.close()
        return wrapped
      },
    })
    await assert.rejects(
      () => createRunnerSwap(RUNNER_SWAP_HEADER_ALLOWANCE, undefined, dir),
      /Saw failed unprivileged swap allocation/u,
    )
    assert.deepEqual(readdirSync(dir), [])

    // 4. open() fails before `created` is set
    setFsMock({
      open: async () => {
        throw new Error('EACCES')
      },
    })
    await assert.rejects(
      () => createRunnerSwap(RUNNER_SWAP_HEADER_ALLOWANCE, undefined, dir),
      /Saw failed unprivileged swap allocation/u,
    )
    assert.deepEqual(readdirSync(dir), [])
    setFsMock(undefined)

    // 5. Unsafe cleanup when swapfile is replaced with a different inode before catch runs
    let swapTicks = 0
    await assert.rejects(
      () =>
        createRunnerSwap(
          RUNNER_SWAP_HEADER_ALLOWANCE,
          () => {
            swapTicks += 1
            if (swapTicks === 2) {
              const entries = readdirSync(dir)
              const createdDir = path.join(dir, entries[0]!)
              const createdFile = path.join(createdDir, 'swapfile')
              rmSync(createdFile)
              writeFileSync(createdFile, 'replaced')
              return 200_000
            }
            return 0
          },
          dir,
        ),
      /Saw unsafe allocation cleanup/u,
    )
  })

  it('measures free disk, detects changed or invalid scratch, and creates swap via storage helper', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-swap-storage-'))
    t.after(() => {
      setFsMock(undefined)
      rmSync(dir, { recursive: true, force: true })
    })

    // create() before freeDisk()
    const unmeasured = createRunnerResourceStorage([dir])
    await assert.rejects(
      () => unmeasured.create(RUNNER_SWAP_HEADER_ALLOWANCE),
      /Saw unmeasured runner temporary directory/u,
    )

    // freeDisk() with invalid statfs values
    setFsMock({
      statfs: async () =>
        ({
          bavail: -1n,
          bsize: 4096n,
          type: 1n,
        }) as unknown as Awaited<ReturnType<typeof realFsPromises.statfs>>,
    })
    await assert.rejects(
      () => createRunnerResourceStorage([dir]).freeDisk(),
      /Saw invalid runner temporary directory capacity/u,
    )
    setFsMock(undefined)

    // Happy path: freeDisk() caches scratch and create() allocates inside it
    const scratchDir = path.join(dir, 'scratch')
    mkdirSync(scratchDir)
    const storage = createRunnerResourceStorage([scratchDir])
    const disk1 = await storage.freeDisk()
    const disk2 = await storage.freeDisk()
    assert.equal(Object.getPrototypeOf(disk1), null)
    assert.equal(disk1.mount, scratchDir)
    assert.equal(disk1.path, disk2.path)
    assert.ok(disk1.availableBytes >= 0)

    const swap = await storage.create(RUNNER_SWAP_HEADER_ALLOWANCE)
    assert.equal(swap.bytes, RUNNER_SWAP_HEADER_ALLOWANCE)
    await validateRunnerSwap(swap)

    // Scratch directory replaced (changed inode) triggers refusal
    rmSync(scratchDir, { recursive: true, force: true })
    mkdirSync(scratchDir)
    await assert.rejects(
      () => storage.create(RUNNER_SWAP_HEADER_ALLOWANCE),
      /Saw changed runner temporary directory/u,
    )
  })
})
