import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => Promise<{
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string | Buffer
  stderr: string | Buffer
  process: unknown
}>

const SPAWN_MOCK_SYMBOL = Symbol.for('vowen.test.powerState.spawn')
const WIN32_MOCK_SYMBOL = Symbol.for('vowen.test.powerState.isWin32')
const globals = globalThis as Record<symbol, unknown>

const childProcessUrl = new URL(
  '../../../.vowen/scripts/process/child-process.mts',
  import.meta.url,
).href

const childProcessMockSource = `
import { spawn as realSpawn } from ${JSON.stringify(childProcessUrl)}
const sym = Symbol.for('vowen.test.powerState.spawn')
export function spawn(command, args = [], options = {}) {
  const handler = globalThis[sym]
  if (typeof handler === 'function') {
    return handler(command, args, options)
  }
  return realSpawn(command, args, options)
}
`

const platformMockSource = `
const sym = Symbol.for('vowen.test.powerState.isWin32')
export function isWin32() {
  const override = globalThis[sym]
  return typeof override === 'function' ? override() : process.platform === 'win32'
}
`

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(childProcessMockSource)}`
const platformMockUrl = `data:text/javascript,${encodeURIComponent(platformMockSource)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/power-state.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === './constants/platform.mts') {
        return { shortCircuit: true, url: platformMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[SPAWN_MOCK_SYMBOL]
  delete globals[WIN32_MOCK_SYMBOL]
})

const powerState = await import('../../../.vowen/scripts/power-state.mts')

function withSpawnMock(t: test.TestContext, handler: SpawnHandler): void {
  const previous = globals[SPAWN_MOCK_SYMBOL]
  globals[SPAWN_MOCK_SYMBOL] = handler
  t.after(() => {
    if (previous === undefined) {
      delete globals[SPAWN_MOCK_SYMBOL]
    } else {
      globals[SPAWN_MOCK_SYMBOL] = previous
    }
  })
}

function withPlatform(t: test.TestContext, platform: NodeJS.Platform): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const previousWin32 = globals[WIN32_MOCK_SYMBOL]
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  globals[WIN32_MOCK_SYMBOL] = () => platform === 'win32'
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
    if (previousWin32 === undefined) {
      delete globals[WIN32_MOCK_SYMBOL]
    } else {
      globals[WIN32_MOCK_SYMBOL] = previousWin32
    }
  })
}

function withBuiltinPowerModule(
  t: test.TestContext,
  loader: () => unknown,
): void {
  const original = process.getBuiltinModule.bind(process)
  mock.method(process, 'getBuiltinModule', (id: string) => {
    if (id === 'node:smol-power') {
      return loader()
    }
    return original(id)
  })
  t.after(() => {
    mock.restoreAll()
  })
}

test('exports expected probe timeout and Linux sysfs constants', () => {
  assert.equal(powerState.POWER_PROBE_TIMEOUT_MS, 2000)
  assert.equal(powerState.POWER_SUPPLY_DIRECTORY, '/sys/class/power_supply')
  assert.equal(powerState.POWER_SUPPLY_LIMIT, 64)
})

test('parsePowerPercentage accepts integer 0..100 strings and numbers and rejects invalid values', () => {
  assert.equal(powerState.parsePowerPercentage('0'), 0)
  assert.equal(powerState.parsePowerPercentage('42'), 42)
  assert.equal(powerState.parsePowerPercentage('100'), 100)
  assert.equal(powerState.parsePowerPercentage(0), 0)
  assert.equal(powerState.parsePowerPercentage(75), 75)
  assert.equal(powerState.parsePowerPercentage(100), 100)

  for (const invalid of [
    '',
    ' ',
    '-1',
    '42.5',
    '101',
    'abc',
    -1,
    101,
    42.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
    undefined,
    {},
  ]) {
    assert.equal(powerState.parsePowerPercentage(invalid), undefined)
  }
})

test('parseLinuxPowerProperties parses trimmed key-value pairs', () => {
  const props = powerState.parseLinuxPowerProperties(
    'POWER_SUPPLY_TYPE=Battery\r\nPOWER_SUPPLY_STATUS=Charging  \nPOWER_SUPPLY_CAPACITY=88',
  )
  assert.equal(props.get('POWER_SUPPLY_TYPE'), 'Battery')
  assert.equal(props.get('POWER_SUPPLY_STATUS'), 'Charging')
  assert.equal(props.get('POWER_SUPPLY_CAPACITY'), '88')
})

test('parseLinuxPowerState classifies Device scope, Battery status, and external supplies', () => {
  assert.equal(
    powerState.parseLinuxPowerState(
      'POWER_SUPPLY_SCOPE=Device\nPOWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging',
    ),
    'unknown',
  )
  assert.equal(
    powerState.parseLinuxPowerState(
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Charging',
    ),
    'ac',
  )
  assert.equal(
    powerState.parseLinuxPowerState(
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging',
    ),
    'battery',
  )
  assert.equal(
    powerState.parseLinuxPowerState(
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Full',
    ),
    'unknown',
  )
  for (const supplyType of ['Mains', 'USB', 'USB_C', 'USB_PD', 'Wireless']) {
    assert.equal(
      powerState.parseLinuxPowerState(
        `POWER_SUPPLY_TYPE=${supplyType}\nPOWER_SUPPLY_ONLINE=1`,
      ),
      'ac',
    )
    assert.equal(
      powerState.parseLinuxPowerState(
        `POWER_SUPPLY_TYPE=${supplyType}\nPOWER_SUPPLY_ONLINE=0`,
      ),
      'unknown',
    )
  }
  assert.equal(
    powerState.parseLinuxPowerState('POWER_SUPPLY_TYPE=UPS'),
    'unknown',
  )
})

test('parseMacPowerSnapshot parses pmset header and single valid percentage', () => {
  assert.deepEqual(
    powerState.parseMacPowerSnapshot(
      "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t85%; charging; 0:30 remaining",
    ),
    { state: 'ac', batteryPercent: 85 },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot(
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t42%; discharging; 3:00 remaining",
    ),
    { state: 'battery', batteryPercent: 42 },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot(
      'Unknown source\n -InternalBattery-0\t50%',
    ),
    { state: 'unknown', batteryPercent: 50 },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot("Now drawing from 'AC Power'\n 50% 60%"),
    { state: 'ac', batteryPercent: undefined },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot("Now drawing from 'AC Power'"),
    { state: 'ac', batteryPercent: undefined },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot("Now drawing from 'Battery Power'\n -5%"),
    { state: 'battery', batteryPercent: undefined },
  )
  assert.deepEqual(
    powerState.parseMacPowerSnapshot(
      "Now drawing from 'Battery Power'\n 12.5%",
    ),
    { state: 'battery', batteryPercent: undefined },
  )
})

test('parseWindowsPowerSnapshot handles malformed JSON, invalid shapes, and valid snapshots', () => {
  assert.deepEqual(powerState.parseWindowsPowerSnapshot('{bad'), {
    state: 'unknown',
    batteryPercent: undefined,
  })
  for (const scalar of ['null', '123', '"text"', 'false']) {
    assert.deepEqual(powerState.parseWindowsPowerSnapshot(scalar), {
      state: 'unknown',
      batteryPercent: undefined,
    })
  }
  assert.deepEqual(
    powerState.parseWindowsPowerSnapshot(
      JSON.stringify({ online: [false, true], percentages: [64] }),
    ),
    { state: 'ac', batteryPercent: 64 },
  )
  assert.deepEqual(
    powerState.parseWindowsPowerSnapshot(
      JSON.stringify({ online: [false], percentages: [19] }),
    ),
    { state: 'battery', batteryPercent: 19 },
  )
  assert.deepEqual(
    powerState.parseWindowsPowerSnapshot(
      JSON.stringify({ online: [], percentages: [10, 20] }),
    ),
    { state: 'unknown', batteryPercent: undefined },
  )
  assert.deepEqual(
    powerState.parseWindowsPowerSnapshot(
      JSON.stringify({ online: ['true'], percentages: 'bad' }),
    ),
    { state: 'unknown', batteryPercent: undefined },
  )
})

test('getNativePowerState probes node:smol-power safely across all return and throw shapes', async t => {
  withBuiltinPowerModule(t, () => null)
  assert.equal(await powerState.getNativePowerState(), 'unknown')

  withBuiltinPowerModule(t, () => 'invalid')
  assert.equal(await powerState.getNativePowerState(), 'unknown')

  withBuiltinPowerModule(t, () => ({}))
  assert.equal(await powerState.getNativePowerState(), 'unknown')

  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => true }))
  assert.equal(await powerState.getNativePowerState(), 'ac')

  withBuiltinPowerModule(t, () => ({ isOnAcPower: async () => false }))
  assert.equal(await powerState.getNativePowerState(), 'battery')

  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => 'yes' }))
  assert.equal(await powerState.getNativePowerState(), 'unknown')

  withBuiltinPowerModule(t, () => ({
    isOnAcPower: () => {
      throw new Error('probe failed')
    },
  }))
  assert.equal(await powerState.getNativePowerState(), 'unknown')

  withBuiltinPowerModule(t, () => {
    throw new Error('builtin unavailable')
  })
  assert.equal(await powerState.getNativePowerState(), 'unknown')
})

test('readPowerStateCommand passes options to spawn and trims stdout', async t => {
  const controller = new AbortController()
  let observed:
    | {
        command: string
        args: readonly string[]
        options: Record<string, unknown> | undefined
      }
    | undefined

  withSpawnMock(t, async (command, args, options) => {
    observed = { command, args, options }
    return {
      code: 0,
      signal: null,
      stdout: '  trimmed output \n',
      stderr: '',
      process: {},
    }
  })

  const out = await powerState.readPowerStateCommand(
    '/usr/bin/pmset',
    ['-g', 'batt'],
    controller.signal,
  )
  assert.equal(out, 'trimmed output')
  assert.equal(observed?.command, '/usr/bin/pmset')
  assert.deepEqual(observed?.args, ['-g', 'batt'])
  assert.equal(observed?.options?.timeout, powerState.POWER_PROBE_TIMEOUT_MS)
  assert.equal(observed?.options?.killSignal, 'SIGKILL')
  assert.equal(observed?.options?.signal, controller.signal)
  assert.equal(observed?.options?.shell, false)
  assert.equal(observed?.options?.stdioString, true)
})

test('readPowerStateCommand works end-to-end with real spawn', async () => {
  const controller = new AbortController()
  const out = await powerState.readPowerStateCommand(
    process.execPath,
    ['-e', "process.stdout.write('  real-spawn  \\n')"],
    controller.signal,
  )
  assert.equal(out, 'real-spawn')
})

test('withPowerProbeDeadline resolves value, falls back on rejection, and aborts on timeout', async t => {
  assert.equal(
    await powerState.withPowerProbeDeadline(async () => 'ok', 'fallback'),
    'ok',
  )
  assert.equal(
    await powerState.withPowerProbeDeadline(async () => {
      throw new Error('boom')
    }, 'fallback'),
    'fallback',
  )

  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => t.mock.timers.reset())
  let seenAborted = false
  const pending = powerState.withPowerProbeDeadline(async signal => {
    signal.addEventListener('abort', () => {
      seenAborted = true
    })
    return await new Promise<string>(() => {})
  }, 'timed-out')
  t.mock.timers.tick(powerState.POWER_PROBE_TIMEOUT_MS)
  assert.equal(await pending, 'timed-out')
  assert.equal(seenAborted, true)
})

test('getLinuxPowerSnapshot and getLinuxPowerState read sysfs entries, enforce limits, and handle abort/errors', async t => {
  t.after(() => mock.restoreAll())

  // Exceeding POWER_SUPPLY_LIMIT returns unknown immediately.
  mock.method(fs, 'readdir', async () =>
    Array.from(
      { length: powerState.POWER_SUPPLY_LIMIT + 1 },
      (_, idx) => `BAT${idx}`,
    ),
  )
  assert.deepEqual(
    await powerState.getLinuxPowerSnapshot(new AbortController().signal),
    { state: 'unknown', batteryPercent: undefined },
  )

  // Battery discharging followed by AC mains online resolves AC + single batteryPercent.
  const files = new Map<string, string>([
    [
      path.join(powerState.POWER_SUPPLY_DIRECTORY, 'BAT0', 'uevent'),
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging\nPOWER_SUPPLY_CAPACITY=75',
    ],
    [
      path.join(powerState.POWER_SUPPLY_DIRECTORY, 'hid-1', 'uevent'),
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_SCOPE=Device\nPOWER_SUPPLY_CAPACITY=20',
    ],
    [
      path.join(powerState.POWER_SUPPLY_DIRECTORY, 'AC', 'uevent'),
      'POWER_SUPPLY_TYPE=Mains\nPOWER_SUPPLY_ONLINE=1',
    ],
  ])
  mock.method(fs, 'readdir', async () => ['BAT0', 'hid-1', 'AC'])
  mock.method(fs, 'readFile', async (target: string) => {
    const data = files.get(target)
    if (data === undefined) {
      throw new Error('missing')
    }
    return data
  })
  assert.deepEqual(
    await powerState.getLinuxPowerSnapshot(new AbortController().signal),
    { state: 'ac', batteryPercent: 75 },
  )
  assert.equal(
    await powerState.getLinuxPowerState(new AbortController().signal),
    'ac',
  )

  // Multiple host batteries omit batteryPercent.
  files.set(
    path.join(powerState.POWER_SUPPLY_DIRECTORY, 'BAT1', 'uevent'),
    'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging\nPOWER_SUPPLY_CAPACITY=50',
  )
  mock.method(fs, 'readdir', async () => ['BAT0', 'BAT1'])
  assert.deepEqual(
    await powerState.getLinuxPowerSnapshot(new AbortController().signal),
    { state: 'battery', batteryPercent: undefined },
  )

  // Unreadable uevent marks batteryPercent undefined even when another entry is readable.
  mock.method(fs, 'readdir', async () => ['BAT0', 'BAD'])
  assert.deepEqual(
    await powerState.getLinuxPowerSnapshot(new AbortController().signal),
    { state: 'battery', batteryPercent: undefined },
  )

  // Pre-aborted signal returns unknown immediately inside loop.
  const aborted = new AbortController()
  aborted.abort()
  mock.method(fs, 'readdir', async () => ['BAT0'])
  assert.deepEqual(await powerState.getLinuxPowerSnapshot(aborted.signal), {
    state: 'unknown',
    batteryPercent: undefined,
  })
})

test('getMacPowerState and getWindowsPowerState delegate to readPowerStateCommand', async t => {
  withSpawnMock(t, async command => {
    if (command === '/usr/bin/pmset') {
      return {
        code: 0,
        signal: null,
        stdout: "Now drawing from 'Battery Power'\n 55%",
        stderr: '',
        process: {},
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: 'True\r\nFalse\r\n',
      stderr: '',
      process: {},
    }
  })

  assert.equal(
    await powerState.getMacPowerState(new AbortController().signal),
    'battery',
  )
  assert.equal(
    await powerState.getWindowsPowerState(new AbortController().signal),
    'ac',
  )

  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: 'False',
    stderr: '',
    process: {},
  }))
  assert.equal(
    await powerState.getWindowsPowerState(new AbortController().signal),
    'battery',
  )

  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: 'unexpected',
    stderr: '',
    process: {},
  }))
  assert.equal(
    await powerState.getWindowsPowerState(new AbortController().signal),
    'unknown',
  )
})

test('getPowerSnapshot dispatches by platform, falls back to native, and handles errors and abort', async t => {
  // Linux branch
  withPlatform(t, 'linux')
  withBuiltinPowerModule(t, () => undefined)
  mock.method(fs, 'readdir', async () => ['BAT0'])
  mock.method(
    fs,
    'readFile',
    async () =>
      'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging\nPOWER_SUPPLY_CAPACITY=63',
  )
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    __proto__: null,
    state: 'battery',
    batteryPercent: 63,
  })

  // Darwin branch with unknown snapshot falling back to native state
  withPlatform(t, 'darwin')
  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => true }))
  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: 'No battery header\n 90%',
    stderr: '',
    process: {},
  }))
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    __proto__: null,
    state: 'ac',
    batteryPercent: 90,
  })

  // Windows branch
  withPlatform(t, 'win32')
  withBuiltinPowerModule(t, () => undefined)
  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: JSON.stringify({ online: [false], percentages: [33] }),
    stderr: '',
    process: {},
  }))
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    __proto__: null,
    state: 'battery',
    batteryPercent: 33,
  })

  // Unsupported platform branch
  withPlatform(t, 'freebsd')
  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => false }))
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    __proto__: null,
    state: 'battery',
    batteryPercent: undefined,
  })

  // Probe throws -> catch returns native state with undefined batteryPercent
  withPlatform(t, 'darwin')
  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => true }))
  withSpawnMock(t, async () => {
    throw new Error('pmset failed')
  })
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    __proto__: null,
    state: 'ac',
    batteryPercent: undefined,
  })

  // Signal aborts while awaiting getNativePowerState
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => t.mock.timers.reset())
  withBuiltinPowerModule(t, () => ({
    isOnAcPower: async () => {
      t.mock.timers.tick(powerState.POWER_PROBE_TIMEOUT_MS)
      return true
    },
  }))
  assert.deepEqual(await powerState.getPowerSnapshot(), {
    state: 'unknown',
    batteryPercent: undefined,
  })
})

test('getPowerState returns native state immediately or dispatches by platform and handles abort', async t => {
  withBuiltinPowerModule(t, () => ({ isOnAcPower: () => true }))
  assert.equal(await powerState.getPowerState(), 'ac')

  // Signal aborts while awaiting getNativePowerState returning unknown
  t.mock.timers.enable({ apis: ['setTimeout'] })
  withBuiltinPowerModule(t, () => ({
    isOnAcPower: async () => {
      t.mock.timers.tick(powerState.POWER_PROBE_TIMEOUT_MS)
      return 'unknown-value'
    },
  }))
  assert.equal(await powerState.getPowerState(), 'unknown')
  t.mock.timers.reset()

  withBuiltinPowerModule(t, () => undefined)

  // Darwin branch
  withPlatform(t, 'darwin')
  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: "Now drawing from 'AC Power'\n 100%",
    stderr: '',
    process: {},
  }))
  assert.equal(await powerState.getPowerState(), 'ac')

  // Linux branch
  withPlatform(t, 'linux')
  mock.method(fs, 'readdir', async () => ['BAT0'])
  mock.method(
    fs,
    'readFile',
    async () => 'POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging',
  )
  assert.equal(await powerState.getPowerState(), 'battery')

  // Win32 branch
  withPlatform(t, 'win32')
  withSpawnMock(t, async () => ({
    code: 0,
    signal: null,
    stdout: 'True',
    stderr: '',
    process: {},
  }))
  assert.equal(await powerState.getPowerState(), 'ac')

  // Unknown platform branch
  withPlatform(t, 'freebsd')
  assert.equal(await powerState.getPowerState(), 'unknown')
})
