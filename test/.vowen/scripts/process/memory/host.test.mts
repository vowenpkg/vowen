import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface HostMockState {
  files: Record<string, string | Error>
  freemem: number
  platform: NodeJS.Platform
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string | null }
  totalmem: number
}

const MOCK_KEY = Symbol.for('vowen.test.hostMemoryMocks')

const mockState: HostMockState = {
  files: {},
  freemem: 0,
  platform: 'darwin',
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '' }),
  totalmem: 16 * 1024 ** 3,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:host-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hostMemoryMocks')]
          export function readFileSync(filePath) {
            const entry = state.files[filePath]
            if (entry instanceof Error) {
              throw entry
            }
            if (typeof entry === 'string') {
              return entry
            }
            throw new Error('ENOENT: ' + filePath)
          }
        `,
      }
    }
    if (url === 'mock:host-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hostMemoryMocks')]
          export default {
            freemem: () => state.freemem,
            totalmem: () => state.totalmem,
          }
        `,
      }
    }
    if (url === 'mock:host-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hostMemoryMocks')]
          export default {
            get platform() {
              return state.platform
            },
          }
        `,
      }
    }
    if (url === 'mock:host-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hostMemoryMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/process/memory/host.mts')
    ) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:host-fs' }
      }
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:host-os' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:host-process' }
      }
      if (specifier === '../child-process.mts') {
        return { shortCircuit: true, url: 'mock:host-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  GIB,
  MINIMUM_HOST_HEADROOM_BYTES,
  evaluateHostMemory,
  formatGigabytes,
  hostMemoryStatus,
  sampleHostMemory,
} = await import('../../../../../.vowen/scripts/process/memory/host.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.files = {}
  mockState.freemem = 0
  mockState.platform = 'darwin'
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '' })
  mockState.totalmem = 16 * GIB
}

test('sampleHostMemory samples darwin telemetry across pressure levels and swap units', () => {
  resetMocks()
  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'kern.memorystatus_vm_pressure_level') {
      return { status: 0, stdout: '1\n' }
    }
    if (args[0] === '-Q') {
      return {
        status: 0,
        stdout: 'System-wide memory free percentage: 50%\n',
      }
    }
    return {
      status: 0,
      stdout: 'total = 2048.00M  used = 512.0M  free = 1536.00M\n',
    }
  }

  const normal = sampleHostMemory({ timeoutMs: 1234.9 })
  assert.equal(normal.platform, 'darwin')
  assert.equal(normal.pressure, 'normal')
  assert.equal(normal.headroomSource, 'reported-free-estimate')
  assert.equal(normal.usableHeadroomBytes, 8 * GIB)
  assert.equal(normal.occupiedSwapBytes, 512 * 1024 ** 2)
  assert.equal(normal.physicalMemoryBytes, 16 * GIB)
  assert.deepEqual(normal.sensors, [
    { name: 'kern.memorystatus_vm_pressure_level', status: 'ok' },
    {
      detail:
        'memory_pressure reports current free percentage; it is an estimate, not free-plus-inactive accounting.',
      name: 'memory_pressure -Q',
      status: 'ok',
    },
  ])
  assert.equal(mockState.spawnCalls[0]?.options.timeout, 1234)

  mockState.spawnCalls.length = 0
  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'kern.memorystatus_vm_pressure_level') {
      return { status: 0, stdout: '2' }
    }
    if (args[0] === '-Q') {
      return { status: 0, stdout: 'unparseable' }
    }
    return { status: 0, stdout: 'used = 2G' }
  }
  const warning = sampleHostMemory({ timeoutMs: 99_999 })
  assert.equal(warning.pressure, 'warning')
  assert.equal(warning.usableHeadroomBytes, undefined)
  assert.equal(warning.occupiedSwapBytes, 2 * GIB)
  assert.equal(warning.sensors[1]?.status, 'unavailable')
  assert.equal(mockState.spawnCalls[0]?.options.timeout, 5000)

  mockState.spawnCalls.length = 0
  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'kern.memorystatus_vm_pressure_level') {
      return { status: 0, stdout: '4' }
    }
    if (args[0] === '-Q') {
      return { status: 1, stdout: null }
    }
    return { status: 0, stdout: 'used = 64K' }
  }
  const critical = sampleHostMemory({ timeoutMs: 0 })
  assert.equal(critical.pressure, 'critical')
  assert.equal(critical.occupiedSwapBytes, 64 * 1024)
  assert.equal(mockState.spawnCalls[0]?.options.timeout, 1)

  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'kern.memorystatus_vm_pressure_level') {
      return { status: 0, stdout: '3' }
    }
    if (args[0] === '-Q') {
      throw new Error('timed out')
    }
    return { status: 0, stdout: 'no swap info' }
  }
  const unknown = sampleHostMemory({ timeoutMs: Number.NaN })
  assert.equal(unknown.pressure, 'unknown')
  assert.equal(unknown.occupiedSwapBytes, undefined)
  assert.deepEqual(unknown.sensors, [
    { name: 'kern.memorystatus_vm_pressure_level', status: 'unavailable' },
    {
      detail:
        'memory_pressure reports current free percentage; it is an estimate, not free-plus-inactive accounting.',
      name: 'memory_pressure -Q',
      status: 'unavailable',
    },
    { name: 'vm.swapusage', role: 'context', status: 'unavailable' },
  ])

  mockState.spawnHandler = () => ({ status: 1, stdout: null })
  const failedCommands = sampleHostMemory()
  assert.equal(failedCommands.pressure, 'unknown')
  assert.equal(failedCommands.occupiedSwapBytes, undefined)
  assert.equal(failedCommands.usableHeadroomBytes, undefined)
})

test('sampleHostMemory samples linux /proc files and fallback platforms', () => {
  resetMocks()
  mockState.platform = 'linux'
  mockState.files = {
    '/proc/meminfo': [
      'MemTotal:       16777216 kB',
      'MemAvailable:    8388608 kB',
      'SwapTotal:       2097152 kB',
      'SwapFree:        1048576 kB',
      'IgnoredLineWithoutSuffix',
    ].join('\n'),
    '/proc/pressure/memory': 'some avg10=0.00\nfull avg10=0.00 avg60=0.00\n',
  }
  const normal = sampleHostMemory()
  assert.equal(normal.platform, 'linux')
  assert.equal(normal.headroomSource, 'available')
  assert.equal(normal.usableHeadroomBytes, 8_388_608 * 1024)
  assert.equal(normal.occupiedSwapBytes, 1_048_576 * 1024)
  assert.equal(normal.physicalMemoryBytes, 16_777_216 * 1024)
  assert.equal(normal.pressure, 'normal')
  assert.deepEqual(normal.sensors, [
    { name: '/proc/meminfo MemAvailable', status: 'ok' },
    { name: '/proc/pressure/memory', status: 'ok' },
  ])

  mockState.files = {
    '/proc/meminfo': 'MemTotal: 1024 kB\n',
    '/proc/pressure/memory': 'full avg10=1.50 avg60=0.25\n',
  }
  const warning = sampleHostMemory()
  assert.equal(warning.pressure, 'warning')
  assert.equal(warning.occupiedSwapBytes, undefined)
  assert.equal(warning.usableHeadroomBytes, undefined)
  assert.equal(warning.sensors[0]?.status, 'unavailable')
  assert.equal(warning.sensors[1]?.status, 'ok')

  mockState.files = {
    '/proc/pressure/memory': 'some avg10=0.10\n',
  }
  const missingFiles = sampleHostMemory()
  assert.equal(missingFiles.pressure, 'unknown')
  assert.equal(missingFiles.physicalMemoryBytes, 16 * GIB)

  mockState.files = {}
  const errored = sampleHostMemory()
  assert.equal(errored.pressure, 'unknown')
  assert.equal(errored.sensors[0]?.status, 'unavailable')
  assert.equal(errored.sensors[1]?.status, 'unavailable')

  mockState.platform = 'win32'
  mockState.freemem = 6 * GIB
  const winWithFree = sampleHostMemory()
  assert.equal(winWithFree.headroomSource, 'os-free')
  assert.equal(winWithFree.usableHeadroomBytes, 6 * GIB)
  assert.deepEqual(winWithFree.sensors, [
    { name: 'node:os freemem', status: 'ok' },
  ])

  mockState.freemem = 0
  const winNoFree = sampleHostMemory()
  assert.equal(winNoFree.headroomSource, undefined)
  assert.equal(winNoFree.usableHeadroomBytes, undefined)
  assert.deepEqual(winNoFree.sensors, [
    { name: 'node:os freemem', status: 'unavailable' },
  ])
})

test('evaluateHostMemory enforces pressure, sensor, telemetry, and headroom rules', () => {
  const baseSnapshot = {
    headroomSource: 'available' as const,
    occupiedSwapBytes: 0,
    physicalMemoryBytes: 16 * GIB,
    platform: 'linux' as const,
    pressure: 'normal' as const,
    sampledAt: 1,
    sensors: [{ name: 'mem', status: 'ok' as const }],
    usableHeadroomBytes: MINIMUM_HOST_HEADROOM_BYTES,
  }

  assert.deepEqual(
    evaluateHostMemory(baseSnapshot, { minimumHeadroomBytes: 0 }),
    { metric: 'telemetry', state: 'unknown' },
  )
  assert.deepEqual(
    evaluateHostMemory({
      ...baseSnapshot,
      pressure: 'bogus' as unknown as 'normal',
    }),
    { metric: 'telemetry', state: 'unknown' },
  )
  assert.deepEqual(
    evaluateHostMemory({ ...baseSnapshot, physicalMemoryBytes: -1 }),
    { metric: 'telemetry', state: 'unknown' },
  )
  assert.deepEqual(
    evaluateHostMemory({ ...baseSnapshot, occupiedSwapBytes: Number.NaN }),
    { metric: 'telemetry', state: 'unknown' },
  )
  assert.deepEqual(
    evaluateHostMemory({ ...baseSnapshot, pressure: 'critical' }),
    { metric: 'pressure', state: 'blocked' },
  )
  assert.deepEqual(
    evaluateHostMemory({
      ...baseSnapshot,
      pressure: 'warning',
      sensors: [
        { name: 'p', status: 'unavailable' },
        { name: 'swap', role: 'context', status: 'unavailable' },
      ],
    }),
    { metric: 'pressure', state: 'blocked' },
  )
  assert.deepEqual(
    evaluateHostMemory({
      ...baseSnapshot,
      pressure: 'warning',
      sensors: [
        { name: 'p', status: 'ok' },
        { name: 'swap', role: 'context', status: 'unavailable' },
      ],
    }),
    { metric: 'headroom', state: 'safe' },
  )
  assert.deepEqual(
    evaluateHostMemory({ ...baseSnapshot, usableHeadroomBytes: undefined }),
    { metric: 'telemetry', state: 'unknown' },
  )
  assert.deepEqual(
    evaluateHostMemory({
      ...baseSnapshot,
      usableHeadroomBytes: MINIMUM_HOST_HEADROOM_BYTES - 1,
    }),
    { metric: 'headroom', state: 'blocked' },
  )
  assert.deepEqual(evaluateHostMemory(baseSnapshot), {
    metric: 'headroom',
    state: 'safe',
  })
})

test('hostMemoryStatus and formatGigabytes format known, unknown, and invalid values', () => {
  assert.equal(formatGigabytes(1.5 * GIB), '1.5 GB')

  assert.equal(
    hostMemoryStatus({
      headroomSource: 'available',
      occupiedSwapBytes: 2 * GIB,
      platform: 'linux',
      pressure: 'normal',
      sampledAt: 1,
      sensors: [{ name: 'mem', status: 'ok' }],
      usableHeadroomBytes: 5 * GIB,
    }),
    'host pressure=normal; headroom=5.0 GB available; swap context=2.0 GB; sensors=mem:ok',
  )

  assert.equal(
    hostMemoryStatus({
      platform: 'linux',
      pressure: 'unknown',
      sampledAt: 1,
      sensors: [],
      usableHeadroomBytes: 1 * GIB,
    }),
    'host pressure=unknown; headroom=1.0 GB unspecified; swap context=unknown; sensors=unknown',
  )

  assert.equal(
    hostMemoryStatus({
      occupiedSwapBytes: -5,
      platform: 'linux',
      pressure: 'unknown',
      sampledAt: 1,
      sensors: [],
      usableHeadroomBytes: Number.NaN,
    }),
    'host pressure=unknown; headroom=invalid; swap context=invalid; sensors=unknown',
  )

  assert.equal(
    hostMemoryStatus({
      platform: 'linux',
      pressure: 'unknown',
      sampledAt: 1,
      sensors: [],
    }),
    'host pressure=unknown; headroom=unknown; swap context=unknown; sensors=unknown',
  )
})
