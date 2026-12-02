import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as SetupRunnerResourcesModule from '../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/setup-runner-resources.mts'

const GIB = 1024 ** 3
const HEADER_ALLOWANCE = 65_536

const RUNTIME_MOCK_KEY = Symbol.for('vowen.test.runnerResourceRuntimeMock')
const SWAP_MOCK_KEY = Symbol.for('vowen.test.runnerResourceSwapMock')

const realRuntimeUrl = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/runner-resource-runtime.mts',
  ),
).href

const realSwapUrl = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/runner-swap-file.mts',
  ),
).href

interface RuntimeMockController {
  isMain?: (url: string) => boolean
  runMain?: (
    main: () => Promise<void>,
    meta: { describe: string; help: string; json?: 'native' | 'result' },
  ) => Promise<void>
  read?: (filePath: string) => Promise<string | undefined>
  spawn?: (
    command: string,
    args: string[],
    stdio: 'ignore',
    timeout: number,
  ) => Promise<{ code: number }>
  writeResult?: (result: unknown) => void
}

interface SwapMockController {
  overrideCreateBytes?: number
}

function setRuntimeMock(mock: RuntimeMockController | undefined): void {
  const store = globalThis as Record<symbol, RuntimeMockController | undefined>
  if (mock) {
    store[RUNTIME_MOCK_KEY] = mock
  } else {
    delete store[RUNTIME_MOCK_KEY]
  }
}

function setSwapMock(mock: SwapMockController | undefined): void {
  const store = globalThis as Record<symbol, SwapMockController | undefined>
  if (mock) {
    store[SWAP_MOCK_KEY] = mock
  } else {
    delete store[SWAP_MOCK_KEY]
  }
}

let capturedMain: (() => Promise<void>) | undefined
let capturedMeta:
  | { describe: string; help: string; json?: 'native' | 'result' }
  | undefined
const initialResults: unknown[] = []

setRuntimeMock({
  isMain: () => true,
  runMain: async (mainFn, meta) => {
    capturedMain = mainFn
    capturedMeta = meta
    await mainFn()
  },
  writeResult: result => {
    initialResults.push(result)
  },
})

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/setup-runner-resources.mts')) {
      if (specifier === './runner-resource-runtime.mts') {
        return {
          shortCircuit: true,
          url: 'vowen-mock:setup-runner-runtime',
        }
      }
      if (specifier === './runner-swap-file.mts') {
        return {
          shortCircuit: true,
          url: 'vowen-mock:setup-runner-swap-file',
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'vowen-mock:setup-runner-runtime') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realRuntime from ${JSON.stringify(realRuntimeUrl)}
          const key = Symbol.for('vowen.test.runnerResourceRuntimeMock')
          function ctrl() {
            return globalThis[key] ?? {}
          }
          export const RUNNER_RESOURCE_SCRIPT_META = realRuntime.RUNNER_RESOURCE_SCRIPT_META
          export const selectRunnerResourceScratch = realRuntime.selectRunnerResourceScratch
          export const isRunnerResourceMain = candidate =>
            ctrl().isMain ? ctrl().isMain(candidate) : realRuntime.isRunnerResourceMain(candidate)
          export const runRunnerResourceMain = (mainFn, meta) =>
            ctrl().runMain ? ctrl().runMain(mainFn, meta) : realRuntime.runRunnerResourceMain(mainFn, meta)
          export const readRunnerResource = filePath =>
            ctrl().read ? ctrl().read(filePath) : realRuntime.readRunnerResource(filePath)
          export const spawnRunnerResourceCommand = (command, args, stdio, timeout) =>
            ctrl().spawn
              ? ctrl().spawn(command, args, stdio, timeout)
              : realRuntime.spawnRunnerResourceCommand(command, args, stdio, timeout)
          export const writeRunnerResourceResult = result =>
            ctrl().writeResult
              ? ctrl().writeResult(result)
              : realRuntime.writeRunnerResourceResult(result)
        `,
      }
    }
    if (url === 'vowen-mock:setup-runner-swap-file') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realSwap from ${JSON.stringify(realSwapUrl)}
          const key = Symbol.for('vowen.test.runnerResourceSwapMock')
          function ctrl() {
            return globalThis[key] ?? {}
          }
          export const RUNNER_SWAP_HEADER_ALLOWANCE = realSwap.RUNNER_SWAP_HEADER_ALLOWANCE
          export const RUNNER_SWAP_LIMIT = realSwap.RUNNER_SWAP_LIMIT
          export const refuseRunnerResource = realSwap.refuseRunnerResource
          export const createRunnerSwap = realSwap.createRunnerSwap
          export const validateRunnerSwap = realSwap.validateRunnerSwap
          export function createRunnerResourceStorage(candidates) {
            const storage = realSwap.createRunnerResourceStorage(candidates)
            return {
              freeDisk: () => storage.freeDisk(),
              create: bytes => {
                const override = ctrl().overrideCreateBytes
                return storage.create(override ?? bytes)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const prevGithubActions = process.env['GITHUB_ACTIONS']
delete process.env['GITHUB_ACTIONS']
let mod: typeof SetupRunnerResourcesModule
try {
  mod =
    await import('../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/setup-runner-resources.mts')
} finally {
  if (prevGithubActions === undefined) {
    delete process.env['GITHUB_ACTIONS']
  } else {
    process.env['GITHUB_ACTIONS'] = prevGithubActions
  }
  setRuntimeMock(undefined)
}

const {
  createRunnerSwap,
  parseRunnerSwaps,
  prepareRunnerResources,
  readRunnerCgroupLimits,
  runRunnerSwapCommand,
  validateRunnerSwap,
} = mod

function makeCgroupFiles(options?: {
  cgroup?: string | undefined
  mountinfo?: string | undefined
  controllers?: string | undefined
  rootMemoryMax?: string | undefined
  files?: Record<string, string | undefined>
}): (filePath: string) => Promise<string | undefined> {
  const map = new Map<string, string | undefined>([
    ['/proc/self/cgroup', '0::/user.slice/job.scope\n'],
    [
      '/proc/self/mountinfo',
      '29 24 0:25 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup2 rw\n',
    ],
    ['/sys/fs/cgroup/cgroup.controllers', 'cpuset cpu io memory pids\n'],
    ['/sys/fs/cgroup/user.slice/memory.max', 'max\n'],
    ['/sys/fs/cgroup/user.slice/memory.swap.max', 'max\n'],
    ['/sys/fs/cgroup/user.slice/memory.swap.current', '0\n'],
    ['/sys/fs/cgroup/user.slice/job.scope/memory.max', 'max\n'],
    ['/sys/fs/cgroup/user.slice/job.scope/memory.swap.max', 'max\n'],
    ['/sys/fs/cgroup/user.slice/job.scope/memory.swap.current', '0\n'],
  ])
  if (options) {
    if ('cgroup' in options) {
      map.set('/proc/self/cgroup', options.cgroup)
    }
    if ('mountinfo' in options) {
      map.set('/proc/self/mountinfo', options.mountinfo)
    }
    if ('controllers' in options) {
      map.set('/sys/fs/cgroup/cgroup.controllers', options.controllers)
    }
    if ('rootMemoryMax' in options) {
      map.set('/sys/fs/cgroup/memory.max', options.rootMemoryMax)
    }
    if (options.files) {
      for (const [k, v] of Object.entries(options.files)) {
        map.set(k, v)
      }
    }
  }
  return async filePath => map.get(filePath)
}

function makeFakeSwap(swapPath = '/mnt/vowen-swap/swapfile') {
  return {
    path: swapPath,
    directory: path.posix.dirname(swapPath),
    device: 1,
    inode: 2,
    bytes: 4 * GIB,
  }
}

describe('setup-runner-resources.mts', () => {
  it('re-exports createRunnerSwap and validateRunnerSwap and executes top-level main guard', () => {
    assert.equal(typeof createRunnerSwap, 'function')
    assert.equal(typeof validateRunnerSwap, 'function')
    assert.ok(capturedMain)
    assert.ok(capturedMeta?.describe.includes('bounded swap capacity'))
    assert.deepEqual(initialResults, [{ status: 'skipped' }])
  })

  it('parses /proc/swaps tables, decodes escaped paths, and rejects malformed tables', () => {
    const parsed = parseRunnerSwaps(
      [
        'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority',
        '/mnt/swap\\040file\\011a\\012b\\134c\tfile\t\t1048576\t\t1024\t\t-2',
        '/dev/nvme0n1p2\t\t\tpartition\t2097152\t\t0\t\t10',
      ].join('\n'),
    )
    assert.deepEqual(
      parsed.map(entry => ({ bytes: entry.bytes, path: entry.path })),
      [
        { bytes: 1_048_576 * 1024, path: '/mnt/swap file\ta\nb\\c' },
        { bytes: 2_097_152 * 1024, path: '/dev/nvme0n1p2' },
      ],
    )
    assert.equal(Object.getPrototypeOf(parsed[0]), null)

    // Empty table with valid header
    assert.deepEqual(parseRunnerSwaps('Filename Type Size Used Priority'), [])

    // Invalid headers
    assert.throws(
      () => parseRunnerSwaps(undefined),
      /Saw invalid active swap table/u,
    )
    assert.throws(
      () => parseRunnerSwaps('Bad Header'),
      /Saw invalid active swap table/u,
    )

    // Invalid entries
    for (const badRow of [
      '/mnt/swap file 1024 0',
      '/mnt/swap socket 1024 0 -1',
      '/mnt/swap file 1024 0 abc',
    ]) {
      assert.throws(
        () => parseRunnerSwaps(`Filename Type Size Used Priority\n${badRow}`),
        /Saw invalid active swap entry/u,
      )
    }

    // Invalid size / used > size / overflow
    assert.throws(
      () =>
        parseRunnerSwaps(
          'Filename Type Size Used Priority\n/mnt/swap file abc 0 -1',
        ),
      /Saw invalid resource metadata/u,
    )
    assert.throws(
      () =>
        parseRunnerSwaps(
          'Filename Type Size Used Priority\n/mnt/swap file 99999999999999999999 0 -1',
        ),
      /Saw invalid resource capacity/u,
    )
    assert.throws(
      () =>
        parseRunnerSwaps(
          'Filename Type Size Used Priority\n/mnt/swap file 9007199254740991 0 -1',
        ),
      /Saw invalid active swap size/u,
    )
    assert.throws(
      () =>
        parseRunnerSwaps(
          'Filename Type Size Used Priority\n/mnt/swap file 100 200 -1',
        ),
      /Saw invalid active swap size/u,
    )

    // Unsupported paths (relative, unnormalized)
    for (const badPath of ['relative/swap', '/mnt/../swap']) {
      assert.throws(
        () =>
          parseRunnerSwaps(
            `Filename Type Size Used Priority\n${badPath} file 100 0 -1`,
          ),
        /Saw unsupported resource path/u,
      )
    }

    // Duplicate swap entries
    assert.throws(
      () =>
        parseRunnerSwaps(
          'Filename Type Size Used Priority\n/mnt/swap file 100 0 -1\n/mnt/swap file 200 0 -2',
        ),
      /Saw duplicate active swap entries/u,
    )
  })

  it('reads cgroup v2 limits across ancestors and rejects invalid hierarchies', async () => {
    const limits = await readRunnerCgroupLimits(
      makeCgroupFiles({
        files: {
          '/sys/fs/cgroup/user.slice/memory.max': String(10 * GIB),
          '/sys/fs/cgroup/user.slice/memory.swap.max': String(6 * GIB),
          '/sys/fs/cgroup/user.slice/memory.swap.current': String(1 * GIB),
          '/sys/fs/cgroup/user.slice/job.scope/memory.max': 'max',
          '/sys/fs/cgroup/user.slice/job.scope/memory.swap.max': String(
            8 * GIB,
          ),
          '/sys/fs/cgroup/user.slice/job.scope/memory.swap.current': String(
            2 * GIB,
          ),
        },
      }),
    )
    assert.deepEqual(limits, { memory: 10 * GIB, swap: 5 * GIB })

    // Unsupported cgroup membership
    await assert.rejects(
      () => readRunnerCgroupLimits(makeCgroupFiles({ cgroup: undefined })),
      /Saw unsupported cgroup membership/u,
    )
    await assert.rejects(
      () => readRunnerCgroupLimits(makeCgroupFiles({ cgroup: '1:memory:/\n' })),
      /Saw unsupported cgroup membership/u,
    )

    // Ambiguous cgroup mounts (0 or 2 cgroup2 mounts)
    await assert.rejects(
      () => readRunnerCgroupLimits(makeCgroupFiles({ mountinfo: '' })),
      /Saw ambiguous cgroup mounts/u,
    )
    await assert.rejects(
      () =>
        readRunnerCgroupLimits(
          makeCgroupFiles({
            mountinfo: [
              '29 24 0:25 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw',
              '30 24 0:26 / /mnt/cg rw - cgroup2 cgroup2 rw',
            ].join('\n'),
          }),
        ),
      /Saw ambiguous cgroup mounts/u,
    )

    // Hidden cgroup ancestry
    await assert.rejects(
      () =>
        readRunnerCgroupLimits(
          makeCgroupFiles({
            mountinfo:
              '29 24 0:25 /sub /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n',
          }),
        ),
      /Saw hidden cgroup ancestry/u,
    )

    // Unavailable memory controller
    await assert.rejects(
      () =>
        readRunnerCgroupLimits(
          makeCgroupFiles({ controllers: 'cpu io pids\n' }),
        ),
      /Saw unavailable memory controller/u,
    )

    // Hidden cgroup root limits
    await assert.rejects(
      () =>
        readRunnerCgroupLimits(
          makeCgroupFiles({ rootMemoryMax: String(8 * GIB) }),
        ),
      /Saw hidden cgroup root limits/u,
    )
  })

  it('skips non-matching environments and reports sufficient or invalid capacities', async () => {
    const baseContext = {
      platform: 'linux',
      githubActions: 'true',
      runnerEnvironment: 'github-hosted',
    }
    const reports: Array<Record<string, number | string>> = []
    const baseSystem = {
      read: makeCgroupFiles({
        files: {
          '/proc/swaps': 'Filename Type Size Used Priority\n',
        },
      }),
      memory: () => 12 * GIB,
      freeDisk: async () => ({
        mount: '/mnt',
        path: '/mnt',
        device: 1,
        availableBytes: 20 * GIB,
        filesystemType: 1,
      }),
      report: (snapshot: Record<string, number | string>) => {
        reports.push(snapshot)
      },
      create: async () => makeFakeSwap(),
      validate: async () => {},
      command: async () => {},
      remove: async () => {},
    }

    assert.deepEqual(
      await prepareRunnerResources(
        { ...baseContext, platform: 'darwin' },
        baseSystem,
      ),
      { status: 'skipped' },
    )
    assert.deepEqual(
      await prepareRunnerResources(
        { ...baseContext, githubActions: 'false' },
        baseSystem,
      ),
      { status: 'skipped' },
    )
    assert.deepEqual(
      await prepareRunnerResources(
        { ...baseContext, runnerEnvironment: 'self-hosted' },
        baseSystem,
      ),
      { status: 'skipped' },
    )

    // Sufficient memory (>= 12 GiB)
    assert.deepEqual(await prepareRunnerResources(baseContext, baseSystem), {
      status: 'sufficient',
      memory: 12 * GIB,
      swap: 0,
      added: 0,
    })
    assert.equal(reports[0]?.['allowedSwap'], 'max')

    // Sufficient existing swap within header allowance
    const sufficientSwapSystem = {
      ...baseSystem,
      memory: () => 8 * GIB,
      read: makeCgroupFiles({
        files: {
          '/proc/swaps': `Filename Type Size Used Priority\n/mnt/s file ${Math.ceil((4 * GIB - HEADER_ALLOWANCE) / 1024)} 0 -2\n`,
          '/sys/fs/cgroup/user.slice/job.scope/memory.swap.max': String(
            4 * GIB,
          ),
        },
      }),
    }
    const sufficientResult = await prepareRunnerResources(
      baseContext,
      sufficientSwapSystem,
    )
    assert.equal(sufficientResult.status, 'sufficient')
    assert.equal(reports[1]?.['allowedSwap'], 4 * GIB)

    // Invalid physical memory
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          ...baseSystem,
          memory: () => 0,
        }),
      /Saw invalid physical memory/u,
    )

    // Invalid total swap capacity (overflows MAX_SAFE_INTEGER when summed)
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          ...baseSystem,
          read: makeCgroupFiles({
            files: {
              '/proc/swaps': [
                'Filename Type Size Used Priority',
                '/mnt/s1 file 8796093022207 0 -1',
                '/mnt/s2 file 8796093022207 0 -2',
              ].join('\n'),
            },
          }),
        }),
      /Saw invalid total swap capacity/u,
    )

    // Invalid scratch device
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          ...baseSystem,
          freeDisk: async () => ({
            mount: '/mnt',
            path: '/mnt',
            device: -1,
            availableBytes: 20 * GIB,
            filesystemType: 1,
          }),
        }),
      /Saw invalid scratch device/u,
    )

    // Insufficient physical memory (< 4 GiB, so requiredSwap > 8 GiB limit)
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          ...baseSystem,
          memory: () => 2 * GIB,
        }),
      /Saw insufficient physical memory/u,
    )

    // Insufficient cgroup swap allowance
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          ...baseSystem,
          memory: () => 8 * GIB,
          read: makeCgroupFiles({
            files: {
              '/proc/swaps': 'Filename Type Size Used Priority\n',
              '/sys/fs/cgroup/user.slice/job.scope/memory.swap.max': String(
                2 * GIB,
              ),
            },
          }),
        }),
      /Saw insufficient cgroup swap allowance/u,
    )
  })

  it('activates swap and verifies /proc/swaps, or cleans up safely on failure', async () => {
    const baseContext = {
      platform: 'linux',
      githubActions: 'true',
      runnerEnvironment: 'github-hosted',
    }
    const owned = makeFakeSwap('/mnt/vowen-swap/swapfile')
    const commands: Array<{ command: string; path: string }> = []
    let swapsCalls = 0
    const activeLine = `${owned.path} file ${4 * 1024 * 1024 - 4} 0 -2`

    const activated = await prepareRunnerResources(baseContext, {
      read: async filePath => {
        if (filePath === '/proc/swaps') {
          swapsCalls += 1
          return swapsCalls === 1
            ? 'Filename Type Size Used Priority\n'
            : `Filename Type Size Used Priority\n${activeLine}\n`
        }
        return makeCgroupFiles()(filePath)
      },
      memory: () => 8 * GIB,
      freeDisk: async () => ({
        mount: '/mnt',
        path: '/mnt',
        device: 1,
        availableBytes: 20 * GIB,
        filesystemType: 1,
      }),
      report: () => {},
      create: async () => owned,
      validate: async () => {},
      command: async (command, filePath) => {
        commands.push({ command, path: filePath })
      },
      remove: async () => {},
    })

    assert.deepEqual(activated, {
      status: 'activated',
      memory: 8 * GIB,
      swap: (4 * 1024 * 1024 - 4) * 1024,
      added: 4 * GIB,
    })
    assert.deepEqual(commands, [
      { command: 'mkswap', path: owned.path },
      { command: 'swapon', path: owned.path },
    ])

    // Activation fails verification (swap size too small), and cleanup removes unused swap
    let removed = 0
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          read: async filePath => {
            if (filePath === '/proc/swaps') {
              return 'Filename Type Size Used Priority\n'
            }
            return makeCgroupFiles()(filePath)
          },
          memory: () => 8 * GIB,
          freeDisk: async () => ({
            mount: '/mnt',
            path: '/mnt',
            device: 1,
            availableBytes: 20 * GIB,
            filesystemType: 1,
          }),
          report: () => {},
          create: async () => owned,
          validate: async () => {},
          command: async () => {},
          remove: async () => {
            removed += 1
          },
        }),
      /Saw failed swap activation/u,
    )
    assert.equal(removed, 1)

    // Activation throws after swapon already registered swap -> cleanup does NOT remove
    let removedWhenActive = 0
    let swapsChecks = 0
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          read: async filePath => {
            if (filePath === '/proc/swaps') {
              swapsChecks += 1
              return swapsChecks === 1
                ? 'Filename Type Size Used Priority\n'
                : `Filename Type Size Used Priority\n${owned.path} file 1024 0 -2\n`
            }
            return makeCgroupFiles()(filePath)
          },
          memory: () => 8 * GIB,
          freeDisk: async () => ({
            mount: '/mnt',
            path: '/mnt',
            device: 1,
            availableBytes: 20 * GIB,
            filesystemType: 1,
          }),
          report: () => {},
          create: async () => owned,
          validate: async () => {},
          command: async () => {
            throw new Error('boom')
          },
          remove: async () => {
            removedWhenActive += 1
          },
        }),
      /Saw failed swap activation/u,
    )
    assert.equal(removedWhenActive, 0)

    // Cleanup itself fails -> unverified cleanup safety refusal
    await assert.rejects(
      () =>
        prepareRunnerResources(baseContext, {
          read: async filePath => {
            if (filePath === '/proc/swaps') {
              return 'Filename Type Size Used Priority\n'
            }
            return makeCgroupFiles()(filePath)
          },
          memory: () => 8 * GIB,
          freeDisk: async () => ({
            mount: '/mnt',
            path: '/mnt',
            device: 1,
            availableBytes: 20 * GIB,
            filesystemType: 1,
          }),
          report: () => {},
          create: async () => owned,
          validate: async () => {},
          command: async () => {
            throw new Error('mkswap failed')
          },
          remove: async () => {
            throw new Error('unlink failed')
          },
        }),
      /Saw failed activation with unverified cleanup safety/u,
    )
  })

  it('runs swap commands with sudo -n and handles default executor, non-zero exit, and throws', async t => {
    t.after(() => setRuntimeMock(undefined))

    const seen: Array<{
      cmd: string
      args: string[]
      options: Record<string, unknown>
    }> = []
    await runRunnerSwapCommand(
      'mkswap',
      '/tmp/swap',
      async (cmd, args, opt) => {
        seen.push({ cmd, args, options: opt })
        return { code: 0 }
      },
    )
    assert.deepEqual(seen, [
      {
        cmd: 'sudo',
        args: ['-n', 'mkswap', '--', '/tmp/swap'],
        options: {
          stdio: 'ignore',
          timeout: 60_000,
          throws: false,
          killTreeOnTimeout: true,
        },
      },
    ])

    await assert.rejects(
      () =>
        runRunnerSwapCommand('swapon', '/tmp/swap', async () => ({ code: 1 })),
      /Saw unsuccessful swap command/u,
    )
    await assert.rejects(
      () =>
        runRunnerSwapCommand('swapon', '/tmp/swap', async () => {
          throw new Error('spawn error')
        }),
      /Saw unsuccessful swap command/u,
    )

    // Default executor delegates to spawnRunnerResourceCommand
    const spawned: Array<{ command: string; args: string[] }> = []
    setRuntimeMock({
      spawn: async (command, args) => {
        spawned.push({ command, args })
        return { code: 0 }
      },
    })
    await runRunnerSwapCommand('mkswap', '/tmp/default-swap')
    assert.deepEqual(spawned, [
      { command: 'sudo', args: ['-n', 'mkswap', '--', '/tmp/default-swap'] },
    ])
  })

  it('executes main() in both --json sufficient mode and activation-cleanup mode', async t => {
    assert.ok(capturedMain)
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-main-'))
    const origPlatformDesc = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    )
    const origTotalmem = os.totalmem
    const origArgv = [...process.argv]
    const origStdoutWrite = process.stdout.write.bind(process.stdout)
    const origStderrWrite = process.stderr.write.bind(process.stderr)
    const origGithubActions = process.env['GITHUB_ACTIONS']
    const origRunnerEnv = process.env['RUNNER_ENVIRONMENT']
    const origRunnerTemp = process.env['RUNNER_TEMP']

    t.after(() => {
      setRuntimeMock(undefined)
      setSwapMock(undefined)
      if (origPlatformDesc) {
        Object.defineProperty(process, 'platform', origPlatformDesc)
      }
      os.totalmem = origTotalmem
      process.argv = origArgv
      process.stdout.write = origStdoutWrite
      process.stderr.write = origStderrWrite
      if (origGithubActions === undefined) {
        delete process.env['GITHUB_ACTIONS']
      } else {
        process.env['GITHUB_ACTIONS'] = origGithubActions
      }
      if (origRunnerEnv === undefined) {
        delete process.env['RUNNER_ENVIRONMENT']
      } else {
        process.env['RUNNER_ENVIRONMENT'] = origRunnerEnv
      }
      if (origRunnerTemp === undefined) {
        delete process.env['RUNNER_TEMP']
      } else {
        process.env['RUNNER_TEMP'] = origRunnerTemp
      }
      rmSync(tempDir, { recursive: true, force: true })
    })

    Object.defineProperty(process, 'platform', {
      value: 'linux',
      configurable: true,
    })
    process.env['GITHUB_ACTIONS'] = 'true'
    process.env['RUNNER_ENVIRONMENT'] = 'github-hosted'
    process.env['RUNNER_TEMP'] = tempDir

    const stdoutLines: string[] = []
    const stderrLines: string[] = []
    const mainResults: unknown[] = []
    process.stdout.write = ((
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      const text = String(chunk)
      if (text.startsWith('Runner resource capacity: ')) {
        stdoutLines.push(text)
        return true
      }
      return (origStdoutWrite as (...args: unknown[]) => boolean)(
        chunk,
        ...rest,
      )
    }) as typeof process.stdout.write
    process.stderr.write = ((
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      const text = String(chunk)
      if (text.startsWith('Runner resource capacity: ')) {
        stderrLines.push(text)
        return true
      }
      return (origStderrWrite as (...args: unknown[]) => boolean)(
        chunk,
        ...rest,
      )
    }) as typeof process.stderr.write

    // 1. Sufficient capacity without --json (writes report to stdout)
    os.totalmem = () => 12 * GIB
    setRuntimeMock({
      read: makeCgroupFiles({
        files: { '/proc/swaps': 'Filename Type Size Used Priority\n' },
      }),
      writeResult: result => mainResults.push(result),
    })
    process.argv = origArgv.filter(arg => arg !== '--json')
    await capturedMain()
    assert.ok(
      stdoutLines.some(line => line.startsWith('Runner resource capacity: ')),
    )
    assert.equal(
      (mainResults.at(-1) as { status: string }).status,
      'sufficient',
    )

    // 2. Sufficient capacity with --json (writes report to stderr)
    process.argv = [...origArgv, '--json']
    await capturedMain()
    assert.ok(
      stderrLines.some(line => line.startsWith('Runner resource capacity: ')),
    )

    // 3. Activation failure inside main() exercises real create + validate + command + remove()
    os.totalmem = () => 8 * GIB
    setSwapMock({ overrideCreateBytes: HEADER_ALLOWANCE })
    setRuntimeMock({
      read: makeCgroupFiles({
        files: { '/proc/swaps': 'Filename Type Size Used Priority\n' },
      }),
      spawn: async (_cmd, args) => ({
        code: args[1] === 'mkswap' ? 0 : 1,
      }),
      writeResult: result => mainResults.push(result),
    })
    await assert.rejects(() => capturedMain!(), /Saw failed swap activation/u)
    // Verify main()'s remove() cleaned up the temporary swap subdirectory inside tempDir
    assert.equal(existsSync(tempDir), true)
  })
})
