import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface CommandCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: unknown
}

interface Iterm2MockState {
  readonly commandCalls: CommandCall[]
  fullDiskAccessProbe: string
  readonly logs: string[]
  runCommandHandler: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => Promise<{ exitCode: number; stderr: string; stdout: string }>
}

const tempProbeRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-iterm2-probe-'))

const MOCK_KEY = Symbol.for('vowen.test.iterm2Mocks')
const mockState: Iterm2MockState = {
  commandCalls: [],
  fullDiskAccessProbe: tempProbeRoot,
  logs: [],
  async runCommandHandler() {
    return { exitCode: 0, stderr: '', stdout: '' }
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:iterm2-ecosystems') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.iterm2Mocks')]
          export async function defaultRunCommand(command, args, options) {
            state.commandCalls.push({ command, args, options })
            return await state.runCommandHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:iterm2-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { fileURLToPath } from 'node:url'
          const state = globalThis[Symbol.for('vowen.test.iterm2Mocks')]
          export const ITERM2_SPEC_PATH = fileURLToPath(
            new URL('../../../../../.vowen/scripts/setup/iterm2/config.json', ${JSON.stringify(import.meta.url)}),
          )
          export const FULL_DISK_ACCESS_PANE =
            'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
          export const FULL_DISK_ACCESS_PROBE = state.fullDiskAccessProbe
        `,
      }
    }
    if (url === 'mock:iterm2-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.iterm2Mocks')]
          export function getScriptLogger() {
            return {
              error(msg) { state.logs.push('error:' + msg) },
              fail(msg) { state.logs.push('fail:' + msg) },
              info(msg) { state.logs.push('info:' + msg) },
              log(msg) { state.logs.push('log:' + msg) },
              success(msg) { state.logs.push('success:' + msg) },
              warn(msg) { state.logs.push('warn:' + msg) },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/iterm2/run.mts')) {
      if (specifier === '../ecosystems.mts') {
        return { shortCircuit: true, url: 'mock:iterm2-ecosystems' }
      }
      if (specifier === '../../paths/setup/iterm2.mts') {
        return { shortCircuit: true, url: 'mock:iterm2-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:iterm2-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

// FULL_DISK_ACCESS_PROBE is imported as a string path by accessSync; provide a
// real string path getter via node:fs mock or Proxy? Wait: accessSync checks
// typeof path === 'string'! Let's check: better to pass a real string path or
// mock node:fs? Let's verify in tests below; we'll replace the probe mock if needed.
const iterm2Module =
  await import('../../../../../.vowen/scripts/setup/iterm2/run.mts')

const {
  applyIterm2Preferences,
  assertIterm2Preference,
  hasFullDiskAccess,
  isIterm2Running,
  iterm2DefaultsArguments,
  iterm2PreferenceLiteral,
  iterm2PreferencesAreSatisfied,
  main,
  parseIterm2Spec,
  readIterm2Preference,
  readIterm2Spec,
  reportFullDiskAccess,
} = iterm2Module

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/iterm2/run.mts',
    import.meta.url,
  ),
)

function resetMocks(): void {
  mockState.commandCalls.length = 0
  mockState.logs.length = 0
  mockState.fullDiskAccessProbe = tempProbeRoot
  mockState.runCommandHandler = async () => ({
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
}

function setPlatform(
  t: { after: (fn: () => void) => void },
  value: string,
): void {
  const original = process.platform
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value,
  })
  t.after(() => {
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: original,
    })
  })
}

describe('iterm2/run.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    rmSync(tempProbeRoot, { recursive: true, force: true })
  })

  it('formats preference literals and defaults CLI arguments', () => {
    assert.equal(
      iterm2PreferenceLiteral({
        control: 'c',
        reason: 'r',
        type: 'bool',
        value: true,
      }),
      '1',
    )
    assert.equal(
      iterm2PreferenceLiteral({
        control: 'c',
        reason: 'r',
        type: 'bool',
        value: false,
      }),
      '0',
    )
    assert.equal(
      iterm2PreferenceLiteral({
        control: 'c',
        reason: 'r',
        type: 'int',
        value: 42,
      }),
      '42',
    )
    assert.deepEqual(
      iterm2DefaultsArguments({
        domain: 'com.example.iterm2',
        key: 'CopySelection',
        preference: { control: 'c', reason: 'r', type: 'bool', value: true },
      }),
      ['write', 'com.example.iterm2', 'CopySelection', '-bool', 'true'],
    )
    assert.deepEqual(
      iterm2DefaultsArguments({
        domain: 'com.example.iterm2',
        key: 'PromptForPasteWhenNotAtPrompt',
        preference: { control: 'c', reason: 'r', type: 'bool', value: false },
      }),
      [
        'write',
        'com.example.iterm2',
        'PromptForPasteWhenNotAtPrompt',
        '-bool',
        'false',
      ],
    )
    assert.deepEqual(
      iterm2DefaultsArguments({
        domain: 'com.example.iterm2',
        key: 'TabCount',
        preference: { control: 'c', reason: 'r', type: 'int', value: 0 },
      }),
      ['write', 'com.example.iterm2', 'TabCount', '-int', '0'],
    )
  })

  it('validates and parses iTerm2 specs and reads the canonical config.json', () => {
    assert.throws(() => parseIterm2Spec('{bad'), /unparseable JSON/u)
    assert.throws(() => parseIterm2Spec('null'), /non-object/u)
    assert.throws(() => parseIterm2Spec('{"domain":""}'), /domain/u)
    assert.throws(
      () => parseIterm2Spec('{"domain":"com.example","preferences":null}'),
      /preferences/u,
    )
    assert.throws(() => assertIterm2Preference('k', null), /non-object/u)
    assert.throws(
      () => assertIterm2Preference('k', { type: 'float', value: 1 }),
      /Invalid iTerm2 preference type/u,
    )
    assert.throws(
      () => assertIterm2Preference('k', { type: 'bool', value: 'yes' }),
      /wanted boolean/u,
    )
    assert.throws(
      () => assertIterm2Preference('k', { type: 'int', value: '1' }),
      /wanted number/u,
    )
    assert.throws(
      () => assertIterm2Preference('k', { type: 'string', value: 1 }),
      /wanted string/u,
    )

    const parsed = parseIterm2Spec(
      JSON.stringify({
        domain: 'com.googlecode.iterm2',
        preferences: {
          A: { control: 'c', reason: 'r', type: 'bool', value: true },
          B: { control: 'c', reason: 'r', type: 'int', value: 0 },
          C: { control: 'c', reason: 'r', type: 'string', value: 'ok' },
        },
      }),
    )
    assert.equal(parsed.domain, 'com.googlecode.iterm2')
    assert.equal(parsed.preferences.size, 3)

    const realSpec = readIterm2Spec()
    assert.equal(realSpec.domain, 'com.googlecode.iterm2')
    assert.ok(realSpec.preferences.has('AllowClipboardAccess'))
  })

  it('checks iTerm2 running status and reads/applies preferences cleanly', async () => {
    resetMocks()
    assert.equal(
      await isIterm2Running({
        runCommand: async () => ({ exitCode: 0, stderr: '', stdout: '1234\n' }),
      }),
      true,
    )
    assert.equal(
      await isIterm2Running({
        runCommand: async () => ({ exitCode: 0, stderr: '', stdout: '  \n' }),
      }),
      false,
    )
    assert.equal(
      await isIterm2Running({
        runCommand: async () => ({ exitCode: 1, stderr: '', stdout: '' }),
      }),
      false,
    )

    assert.equal(
      await readIterm2Preference({
        domain: 'd',
        key: 'k',
        runCommand: async () => ({ exitCode: 0, stderr: '', stdout: ' 1 \n' }),
      }),
      '1',
    )
    assert.equal(
      await readIterm2Preference({
        domain: 'd',
        key: 'k',
        runCommand: async () => ({ exitCode: 1, stderr: '', stdout: '' }),
      }),
      '',
    )

    const spec = parseIterm2Spec(
      JSON.stringify({
        domain: 'com.googlecode.iterm2',
        preferences: {
          AlreadySet: { control: 'c', reason: 'r', type: 'bool', value: true },
          NeedsWrite: { control: 'c', reason: 'r', type: 'int', value: 0 },
          Unrecognized: {
            control: 'c',
            reason: 'r',
            type: 'bool',
            value: false,
          },
        },
      }),
    )

    const reads = new Map<string, string>([
      ['AlreadySet', '1'],
      ['NeedsWrite', ''],
      ['Unrecognized', '1'],
    ])
    const outcomes = await applyIterm2Preferences({
      runCommand: async (_cmd, args) => {
        if (args[0] === 'read') {
          const key = args[2]!
          const val = reads.get(key) ?? ''
          return { exitCode: val ? 0 : 1, stderr: '', stdout: val }
        }
        if (args[0] === 'write' && args[2] === 'NeedsWrite') {
          reads.set('NeedsWrite', '0')
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      },
      spec,
    })

    assert.deepEqual(outcomes, [
      {
        applied: true,
        changed: false,
        key: 'AlreadySet',
        observed: '1',
        wanted: '1',
      },
      {
        applied: true,
        changed: true,
        key: 'NeedsWrite',
        observed: '0',
        wanted: '0',
      },
      {
        applied: false,
        changed: true,
        key: 'Unrecognized',
        observed: '1',
        wanted: '0',
      },
    ])
    assert.equal(iterm2PreferencesAreSatisfied(outcomes), false)
    assert.equal(iterm2PreferencesAreSatisfied(outcomes.slice(0, 2)), true)
  })

  it('probes Full Disk Access and opens System Settings only when missing', async () => {
    resetMocks()
    assert.equal(hasFullDiskAccess(), true)
    await reportFullDiskAccess({
      runCommand: async (command, args, options) => {
        mockState.commandCalls.push({ command, args, options })
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })
    assert.equal(mockState.commandCalls.length, 0)
  })

  it('main() skips on non-macOS and executes full macOS flow with mocked commands', async t => {
    resetMocks()
    setPlatform(t, 'linux')
    assert.equal(await main(), 0)
    assert.match(
      mockState.logs[0]!,
      /iTerm2 preferences are macOS-only; nothing to do on linux\./u,
    )

    resetMocks()
    setPlatform(t, 'darwin')
    const store = new Map<string, string>([
      ['AllowClipboardAccess', '1'],
      ['CopySelection', '1'],
      ['NoSyncSuppressClipboardAccessDeniedWarning', '1'],
      ['NoSyncDoNotWarnBeforeMultilinePaste', '1'],
      ['NoSyncDoNotWarnBeforeMultilinePaste_selection', '0'],
      ['NoSyncDoNotWarnBeforePastingOneLineEndingInNewlineAtShellPrompt', '1'],
      [
        'NoSyncDoNotWarnBeforePastingOneLineEndingInNewlineAtShellPrompt_selection',
        '0',
      ],
      ['PromptForPasteWhenNotAtPrompt', '0'],
    ])
    mockState.runCommandHandler = async (command, args) => {
      if (command === 'defaults' && args[0] === 'read') {
        const val = store.get(args[2]!) ?? ''
        return { exitCode: val ? 0 : 1, stderr: '', stdout: val }
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    }
    assert.equal(await main(), 0)
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('8 of 8 set, 0 changed now.'),
      ),
    )

    resetMocks()
    store.set('AllowClipboardAccess', '0')
    store.delete('CopySelection')
    mockState.runCommandHandler = async (command, args) => {
      if (command === 'defaults' && args[0] === 'read') {
        const key = args[2]!
        const val = store.get(key) ?? ''
        return { exitCode: val ? 0 : 1, stderr: '', stdout: val }
      }
      if (command === 'defaults' && args[0] === 'write') {
        if (args[2] === 'AllowClipboardAccess') {
          store.set('AllowClipboardAccess', '1')
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      }
      if (command === 'pgrep') {
        return { exitCode: 0, stderr: '', stdout: '999\n' }
      }
      return { exitCode: 0, stderr: '', stdout: '' }
    }

    assert.equal(await main(), 0)
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('CopySelection reads (unset); wanted 1.'),
      ),
    )
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('7 of 8 set, 2 changed now.'),
      ),
    )
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes(
          'iTerm2 is running and rewrites its preferences on quit',
        ),
      ),
    )
  })

  it('CLI entrypoint supports --describe and executes safely with mocked dependencies', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-iterm2-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const describeRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRun.status, 0, describeRun.stderr)
    assert.match(describeRun.stdout, /iTerm2 clipboard and paste preferences/u)

    const ecoMock = path.join(dir, 'ecosystems.mjs')
    const pathsMock = path.join(dir, 'paths.mjs')
    const scriptOutMock = path.join(dir, 'script-output.mjs')
    const preload = path.join(dir, 'preload.mjs')

    const realSpecPath = fileURLToPath(
      new URL(
        '../../../../../.vowen/scripts/setup/iterm2/config.json',
        import.meta.url,
      ),
    )

    writeFileSync(
      ecoMock,
      `export async function defaultRunCommand(command, args) {
        if (command === 'defaults' && args[0] === 'read') {
          const val = args[2].endsWith('_selection') || args[2] === 'PromptForPasteWhenNotAtPrompt' ? '0' : '1'
          return { exitCode: 0, stderr: '', stdout: val }
        }
        return { exitCode: 0, stderr: '', stdout: '' }
      }\n`,
      'utf8',
    )
    writeFileSync(
      pathsMock,
      `export const ITERM2_SPEC_PATH = ${JSON.stringify(realSpecPath)}
export const FULL_DISK_ACCESS_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
export const FULL_DISK_ACCESS_PROBE = process.env.VOWEN_TEST_FDA_PROBE
`,
      'utf8',
    )
    writeFileSync(
      scriptOutMock,
      `export function getScriptLogger() {
        const write = msg => process.stdout.write(msg + '\\n')
        return { error: write, fail: write, info: write, log: write, success: write, warn: write }
      }\n`,
      'utf8',
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/iterm2/run.mts')) {
      if (specifier === '../ecosystems.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(ecoMock).href)} }
      }
      if (specifier === '../../paths/setup/iterm2.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(scriptOutMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
      'utf8',
    )

    // Probe granted case
    const probeExists = path.join(dir, 'probe-ok')
    mkdirSync(probeExists, { recursive: true })
    const okRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, VOWEN_TEST_FDA_PROBE: probeExists },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)

    // Probe missing case (covers reportFullDiskAccess missing branch + open call)
    const missingProbe = path.join(dir, 'probe-missing')
    const missingRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, VOWEN_TEST_FDA_PROBE: missingProbe },
      },
    )
    assert.equal(missingRun.status, 0, missingRun.stderr)
    assert.match(missingRun.stdout, /Full Disk Access is missing/u)
  })
})
