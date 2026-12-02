import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync as realExistsSync,
  mkdirSync as realMkdirSync,
  mkdtempSync,
  readFileSync as realReadFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnSyncCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: Record<string, unknown>
}

interface SpawnSyncResultLike {
  readonly status: number | null
  readonly stderr?: string | Buffer | null
  readonly stdout?: string | Buffer | null
}

interface GitSyncCall {
  readonly args: readonly string[]
  readonly options: Record<string, unknown>
}

interface GitSyncResultLike {
  readonly status: number | null
  readonly stderr?: string | Buffer | null
  readonly stdout?: string | Buffer | null
}

interface PromptLessMockState {
  existsSyncOverride?: ((filePath: string) => boolean) | undefined
  gitSyncCalls: GitSyncCall[]
  gitSyncHandler: (call: GitSyncCall) => GitSyncResultLike
  isMainModule: boolean
  readFileSyncOverride?:
    | ((filePath: string, encoding: BufferEncoding) => string)
    | undefined
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/setup-is-prompt-less.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')

const state: PromptLessMockState = {
  existsSyncOverride: undefined,
  gitSyncCalls: [],
  gitSyncHandler: () => ({ status: 1, stderr: '', stdout: '' }),
  isMainModule: true,
  readFileSyncOverride: undefined,
  runMainCalls: [],
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 1, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = {
  realExistsSync,
  realMkdirSync,
  realReadFileSync,
  state,
}

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const ctx = globalThis[Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  ctx.state.spawnSyncCalls.push(call)
  return ctx.state.spawnSyncHandler(call)
}
`)

const GIT_EXEC_MOCK_URL = inlineModule(`
const ctx = globalThis[Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')]
export function gitSync(args = [], options = {}) {
  const call = { args: [...args], options }
  ctx.state.gitSyncCalls.push(call)
  return ctx.state.gitSyncHandler(call)
}
`)

const FS_MOCK_URL = inlineModule(`
const ctx = globalThis[Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')]
export function existsSync(filePath) {
  if (ctx.state.existsSyncOverride) {
    return ctx.state.existsSyncOverride(String(filePath))
  }
  return ctx.realExistsSync(filePath)
}
export function mkdirSync(dirPath, options) {
  return ctx.realMkdirSync(dirPath, options)
}
export function readFileSync(filePath, encoding) {
  if (ctx.state.readFileSyncOverride) {
    return ctx.state.readFileSyncOverride(String(filePath), encoding)
  }
  return ctx.realReadFileSync(filePath, encoding)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const ctx = globalThis[Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')]
export function isMainModule() {
  return ctx.state.isMainModule
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const ctx = globalThis[Symbol.for('vowen.test.check.setup_is_prompt_less.mocks')]
export function runMain(fn, meta) {
  ctx.state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const mod =
  await import('../../../../.vowen/scripts/check/setup-is-prompt-less.mts')

const {
  evaluateVowenTokenInEnv,
  findBridgeRcDisplayPath,
  findGpgTtyRcDisplayPath,
  isMac,
  lastEffectiveIndex,
  main,
  parseTtl,
  pinentrySatisfied,
  planFixes,
  planGpgAgentConfFix,
  planGpgTtyFix,
  resolveFixPaths,
  upsertDirectiveLine,
} = mod

function makeTempHome(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-promptless-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function captureLogs(t: test.TestContext): string[] {
  const lines: string[] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  return lines
}

function setArgv(t: test.TestContext, argv: string[]): void {
  const prev = process.argv
  process.argv = argv
  t.after(() => {
    process.argv = prev
  })
}

function mockHomeAndPlatform(
  t: test.TestContext,
  home: string,
  platform: NodeJS.Platform,
): void {
  t.mock.method(os, 'homedir', () => home)
  t.mock.method(os, 'platform', () => platform)
}

beforeEach(() => {
  state.existsSyncOverride = undefined
  state.gitSyncCalls.length = 0
  state.gitSyncHandler = () => ({ status: 1, stderr: '', stdout: '' })
  state.readFileSyncOverride = undefined
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 1, stderr: '', stdout: '' })
  process.exitCode = undefined
})

test('CLI entrypoint registers runMain when isMainModule returns true', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.match(entry.meta.describe, /prompt-less/)
  assert.match(entry.meta.help, /--fix/)
  assert.equal(entry.meta.json, 'result')

  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'linux')
  setArgv(t, ['node', 'setup-is-prompt-less.mts'])

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: undefined },
    () => {
      entry.fn()
    },
  )
  assert.equal(process.exitCode, 1)
  assert.ok(logs.some(line => line.includes('prompt-less auth setup audit')))
})

test('isMac reflects os.platform()', t => {
  t.mock.method(os, 'platform', () => 'darwin')
  assert.equal(isMac(), true)

  t.mock.method(os, 'platform', () => 'linux')
  assert.equal(isMac(), false)
})

test('parseTtl parses comments, blank lines, inline comments, CRLF, and last-wins duplicates', () => {
  assert.equal(parseTtl('', 'default-cache-ttl'), undefined)
  assert.equal(
    parseTtl(
      '# default-cache-ttl 28800\n\nmax-cache-ttl 100\n',
      'default-cache-ttl',
    ),
    undefined,
  )
  assert.equal(
    parseTtl(
      'default-cache-ttl 600\r\ndefault-cache-ttl 28800 # 8h\r\ndefault-cache-ttl invalid\r\n',
      'default-cache-ttl',
    ),
    28_800,
  )
})

test('findGpgTtyRcDisplayPath checks rc files in order and skips unreadable files', t => {
  const home = makeTempHome(t)
  assert.equal(findGpgTtyRcDisplayPath(home), undefined)

  // Directory at .zshenv causes readFileSync to throw EISDIR; should skip to .zshrc.
  realMkdirSync(path.join(home, '.zshenv'))
  writeFileSync(path.join(home, '.zshrc'), '# no export here\n', 'utf8')
  writeFileSync(path.join(home, '.bashrc'), '  export GPG_TTY=$(tty)\n', 'utf8')
  assert.equal(findGpgTtyRcDisplayPath(home), '~/.bashrc')

  writeFileSync(path.join(home, '.zshrc'), 'export GPG_TTY=$(tty)\n', 'utf8')
  assert.equal(findGpgTtyRcDisplayPath(home), '~/.zshrc')
})

test('findBridgeRcDisplayPath checks rc files in order and skips unreadable files', t => {
  const home = makeTempHome(t)
  assert.equal(findBridgeRcDisplayPath(home), undefined)

  realMkdirSync(path.join(home, '.zshenv'))
  writeFileSync(path.join(home, '.zshrc'), '# plain rc\n', 'utf8')
  assert.equal(findBridgeRcDisplayPath(home), undefined)

  writeFileSync(
    path.join(home, '.bash_profile'),
    '# BEGIN vowen-cli env\nexport FOO=1\n',
    'utf8',
  )
  assert.equal(findBridgeRcDisplayPath(home), '~/.bash_profile')
})

test('evaluateVowenTokenInEnv handles TOKEN, KEY, whitespace, bridge rc, and missing state', () => {
  const tokenWin = evaluateVowenTokenInEnv({
    apiKey: 'key-1234',
    apiToken: 'tok-123456',
    bridgeRcDisplayPath: undefined,
  })
  assert.equal(tokenWin.ok, true)
  assert.match(tokenWin.detail, /SOCKET_API_TOKEN set \(length 10\)/)

  const keyOnly = evaluateVowenTokenInEnv({
    apiKey: 'key-1234',
    apiToken: '   ',
    bridgeRcDisplayPath: undefined,
  })
  assert.equal(keyOnly.ok, true)
  assert.match(keyOnly.detail, /SOCKET_API_KEY set \(length 8\)/)

  const bridged = evaluateVowenTokenInEnv({
    apiKey: undefined,
    apiToken: undefined,
    bridgeRcDisplayPath: '~/.zshenv',
  })
  assert.equal(bridged.ok, true)
  assert.match(bridged.detail, /shell-rc-bridge block exists in ~\/\.zshenv/)

  const missing = evaluateVowenTokenInEnv({
    apiKey: '',
    apiToken: undefined,
    bridgeRcDisplayPath: undefined,
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.fix?.includes('tools.mts'))
})

test('resolveFixPaths, lastEffectiveIndex, and upsertDirectiveLine behave deterministically', () => {
  const paths = resolveFixPaths('/tmp/example-home')
  assert.equal(paths.gnupgDir, '/tmp/example-home/.gnupg')
  assert.equal(
    paths.gpgAgentConfPath,
    '/tmp/example-home/.gnupg/gpg-agent.conf',
  )
  assert.equal(paths.zshenvPath, '/tmp/example-home/.zshenv')
  assert.deepEqual(paths.otherRcPaths, [
    '/tmp/example-home/.zshrc',
    '/tmp/example-home/.bashrc',
    '/tmp/example-home/.bash_profile',
    '/tmp/example-home/.profile',
  ])

  const lines = [
    '# default-cache-ttl 10',
    '',
    'default-cache-ttl 600',
    'max-cache-ttl 600',
    'default-cache-ttl 1200',
  ]
  assert.equal(lastEffectiveIndex(lines, /^default-cache-ttl\s/), 4)
  assert.equal(lastEffectiveIndex(lines, /^pinentry-program\s/), -1)

  upsertDirectiveLine(lines, /^default-cache-ttl\s/, 'default-cache-ttl 28800')
  assert.equal(lines[4], 'default-cache-ttl 28800')

  upsertDirectiveLine(
    lines,
    /^pinentry-program\s/,
    'pinentry-program /opt/homebrew/bin/pinentry-mac',
  )
  assert.equal(
    lines[lines.length - 1],
    'pinentry-program /opt/homebrew/bin/pinentry-mac',
  )
})

test('planGpgAgentConfFix handles missing conf, partial/low TTLs, pinentry updates, and no-op', () => {
  const fresh = planGpgAgentConfFix(
    '/home/.gnupg/gpg-agent.conf',
    undefined,
    undefined,
  )
  assert.ok(fresh)
  assert.equal(
    fresh.content,
    'default-cache-ttl 28800\nmax-cache-ttl 28800\ndefault-cache-ttl-ssh 28800\nmax-cache-ttl-ssh 28800\n',
  )
  assert.deepEqual(fresh.changes, [
    'created with 8h (28800s) cache-TTL directives',
  ])

  const freshWithPinentry = planGpgAgentConfFix(
    '/home/.gnupg/gpg-agent.conf',
    undefined,
    '/opt/homebrew/bin/pinentry-mac',
  )
  assert.ok(freshWithPinentry)
  assert.ok(
    freshWithPinentry.content.endsWith(
      'pinentry-program /opt/homebrew/bin/pinentry-mac\n',
    ),
  )
  assert.equal(freshWithPinentry.changes.length, 2)

  const partial = planGpgAgentConfFix(
    '/home/.gnupg/gpg-agent.conf',
    'default-cache-ttl 600\n',
    '/opt/homebrew/bin/pinentry-mac',
  )
  assert.ok(partial)
  assert.equal(
    partial.content,
    'default-cache-ttl 28800\nmax-cache-ttl 28800\npinentry-program /opt/homebrew/bin/pinentry-mac\n',
  )
  assert.deepEqual(partial.changes, [
    'raised default-cache-ttl from 600 to 28800',
    'added `max-cache-ttl 28800`',
    'set pinentry-program /opt/homebrew/bin/pinentry-mac',
  ])

  const wrongPinentry = planGpgAgentConfFix(
    '/home/.gnupg/gpg-agent.conf',
    'default-cache-ttl 28800\nmax-cache-ttl 28800\npinentry-program /usr/bin/pinentry-curses',
    '/opt/homebrew/bin/pinentry-mac',
  )
  assert.ok(wrongPinentry)
  assert.equal(
    wrongPinentry.content,
    'default-cache-ttl 28800\nmax-cache-ttl 28800\npinentry-program /opt/homebrew/bin/pinentry-mac\n',
  )

  const noOp = planGpgAgentConfFix(
    '/home/.gnupg/gpg-agent.conf',
    'default-cache-ttl 28800\nmax-cache-ttl 28800\npinentry-program /opt/homebrew/bin/pinentry-mac\n',
    '/opt/homebrew/bin/pinentry-mac',
  )
  assert.equal(noOp, undefined)
})

test('planGpgTtyFix handles existing exports, empty/missing zshenv, and trailing newline preservation', () => {
  assert.equal(
    planGpgTtyFix('/home/.zshenv', 'export GPG_TTY=$(tty)\n', []),
    undefined,
  )
  assert.equal(
    planGpgTtyFix('/home/.zshenv', undefined, [
      undefined,
      'export GPG_TTY=$(tty)',
    ]),
    undefined,
  )

  const created = planGpgTtyFix('/home/.zshenv', undefined, [])
  assert.deepEqual(created, {
    changes: ['appended `export GPG_TTY=$(tty)`'],
    content: 'export GPG_TTY=$(tty)\n',
    path: '/home/.zshenv',
  })

  const emptyFile = planGpgTtyFix('/home/.zshenv', '', [])
  assert.equal(emptyFile?.content, 'export GPG_TTY=$(tty)\n')

  const withNewline = planGpgTtyFix('/home/.zshenv', 'export FOO=1\n', [])
  assert.equal(withNewline?.content, 'export FOO=1\nexport GPG_TTY=$(tty)\n')

  const withoutNewline = planGpgTtyFix('/home/.zshenv', 'export FOO=1', [])
  assert.equal(withoutNewline?.content, 'export FOO=1\nexport GPG_TTY=$(tty)\n')
})

test('planFixes combines conf, tty, and manual pinentry-mac guidance', () => {
  const full = planFixes({
    gpgAgentConfContent: undefined,
    gpgAgentConfPath: '/home/.gnupg/gpg-agent.conf',
    otherRcContents: [],
    pinentryMacMissing: true,
    pinentryMacPath: undefined,
    zshenvContent: undefined,
    zshenvPath: '/home/.zshenv',
  })
  assert.equal(full.writes.length, 2)
  assert.equal(full.reloadGpgAgent, true)
  assert.equal(full.manual.length, 1)

  const empty = planFixes({
    gpgAgentConfContent: 'default-cache-ttl 28800\nmax-cache-ttl 28800\n',
    gpgAgentConfPath: '/home/.gnupg/gpg-agent.conf',
    otherRcContents: ['export GPG_TTY=$(tty)'],
    pinentryMacMissing: false,
    pinentryMacPath: undefined,
    zshenvContent: undefined,
    zshenvPath: '/home/.zshenv',
  })
  assert.equal(empty.writes.length, 0)
  assert.equal(empty.reloadGpgAgent, false)
  assert.equal(empty.manual.length, 0)
})

test('pinentrySatisfied checks configured pinentry-mac binary existence', t => {
  const home = makeTempHome(t)
  const binPath = path.join(home, 'pinentry-mac')

  assert.equal(pinentrySatisfied(undefined), false)
  assert.equal(
    pinentrySatisfied('pinentry-program /usr/bin/pinentry-curses\n'),
    false,
  )
  assert.equal(pinentrySatisfied(`pinentry-program ${binPath}\n`), false)

  writeFileSync(binPath, '#!/bin/sh\n', 'utf8')
  assert.equal(pinentrySatisfied(`pinentry-program ${binPath}\n`), true)
})

test('main() audit mode passes (exitCode 0) on healthy macOS setup', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'darwin')
  setArgv(t, ['node', 'setup-is-prompt-less.mts'])

  const pinentryPath = path.join(home, 'bin', 'pinentry-mac')
  realMkdirSync(path.dirname(pinentryPath), { recursive: true })
  writeFileSync(pinentryPath, '#!/bin/sh\n', 'utf8')

  const gnupgDir = path.join(home, '.gnupg')
  realMkdirSync(gnupgDir, { recursive: true })
  writeFileSync(
    path.join(gnupgDir, 'gpg-agent.conf'),
    `default-cache-ttl 28800\nmax-cache-ttl 28800\npinentry-program ${pinentryPath}\n`,
    'utf8',
  )
  writeFileSync(path.join(home, '.zshenv'), 'export GPG_TTY=$(tty)\n', 'utf8')

  state.gitSyncHandler = call => {
    const key = call.args[call.args.length - 1]
    if (key === 'commit.gpgsign') {
      return { status: 0, stdout: 'true\n' }
    }
    if (key === 'user.signingkey') {
      return { status: 0, stdout: 'KEY123\n' }
    }
    return { status: 1, stdout: '' }
  }
  state.spawnSyncHandler = call => {
    if (call.command === 'gpg' || call.command === 'security') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: 'vowen-tok-123' },
    () => {
      main()
    },
  )

  assert.equal(process.exitCode, 0)
  assert.ok(logs.some(line => line.includes('(6/6 ok)')))
  assert.equal(
    state.spawnSyncCalls.some(c => c.command === 'gpg'),
    true,
  )
  assert.equal(
    state.spawnSyncCalls.some(c => c.command === 'security'),
    true,
  )
})

test('main() audit mode fails (exitCode 1) when checks fail and handles unreadable conf + non-string git stdout', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'darwin')
  setArgv(t, ['node', 'setup-is-prompt-less.mts'])

  // Directory at gpg-agent.conf causes readGpgAgentConf catch branch to return undefined.
  realMkdirSync(path.join(home, '.gnupg', 'gpg-agent.conf'), {
    recursive: true,
  })

  state.gitSyncHandler = call => {
    const key = call.args[call.args.length - 1]
    if (key === 'commit.gpgsign') {
      return { status: 0, stdout: 'true\n' }
    }
    if (key === 'user.signingkey') {
      // Non-string stdout exercises `typeof r.stdout === 'string'` false branch.
      return { status: 0, stdout: Buffer.from('IGNORED') }
    }
    return { status: 1, stdout: '' }
  }
  state.spawnSyncHandler = () => ({ status: 1, stdout: '' })

  withEnvSync(
    { SOCKET_API_KEY: 'legacy-key', SOCKET_API_TOKEN: undefined },
    () => {
      main()
    },
  )

  assert.equal(process.exitCode, 1)
  assert.ok(logs.some(line => line.includes('[FAIL]')))
  assert.ok(logs.some(line => line.includes('fix:')))
  assert.ok(logs.some(line => line.includes('SOCKET_API_KEY set')))
})

test('main() --fix creates conf and zshenv, wires brew pinentry-mac, and reloads gpg-agent', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'darwin')
  setArgv(t, ['node', 'setup-is-prompt-less.mts', '--fix'])

  const brewPrefix = path.join(home, 'brew')
  const brewPinentry = path.join(brewPrefix, 'bin', 'pinentry-mac')
  realMkdirSync(path.dirname(brewPinentry), { recursive: true })
  writeFileSync(brewPinentry, '#!/bin/sh\n', 'utf8')

  state.spawnSyncHandler = call => {
    if (call.command === 'brew') {
      return { status: 0, stdout: `${brewPrefix}\n` }
    }
    if (call.command === 'gpg-connect-agent') {
      return { status: 0, stdout: 'OK\n' }
    }
    if (call.command === 'security') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: 'tok-abc' },
    () => {
      main()
    },
  )

  assert.equal(process.exitCode, 0)
  const conf = realReadFileSync(
    path.join(home, '.gnupg', 'gpg-agent.conf'),
    'utf8',
  )
  assert.ok(conf.includes('default-cache-ttl 28800'))
  assert.ok(conf.includes(`pinentry-program ${brewPinentry}`))
  const zshenv = realReadFileSync(path.join(home, '.zshenv'), 'utf8')
  assert.ok(zshenv.includes('export GPG_TTY=$(tty)'))
  assert.ok(
    logs.some(line =>
      line.includes('ran `gpg-connect-agent reloadagent /bye`'),
    ),
  )
})

test('main() --fix falls back when brew fails, logs WARN on reload failure, and reports missing pinentry-mac', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'darwin')
  setArgv(t, ['node', 'setup-is-prompt-less.mts', '--fix'])

  // Directory at .zshenv triggers readIfExists catch branch; .zshrc satisfies GPG_TTY.
  realMkdirSync(path.join(home, '.zshenv'))
  writeFileSync(path.join(home, '.zshrc'), 'export GPG_TTY=$(tty)\n', 'utf8')

  // Simulate brew returning non-string stdout and neither fallback pinentry-mac existing.
  state.existsSyncOverride = filePath => {
    if (
      filePath === '/opt/homebrew/bin/pinentry-mac' ||
      filePath === '/usr/local/bin/pinentry-mac'
    ) {
      return false
    }
    return realExistsSync(filePath)
  }
  state.spawnSyncHandler = call => {
    if (call.command === 'brew') {
      return { status: 1, stdout: Buffer.from('') }
    }
    if (call.command === 'gpg-connect-agent') {
      return { status: 1, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: undefined },
    () => {
      main()
    },
  )

  assert.equal(process.exitCode, 1)
  assert.ok(
    logs.some(line =>
      line.includes('WARN: `gpg-connect-agent reloadagent /bye` failed'),
    ),
  )
  assert.ok(
    logs.some(line => line.includes('manual: brew install pinentry-mac')),
  )
})

test('main() --fix uses /opt/homebrew/bin/pinentry-mac fallback when brew fails and makes no changes when already satisfied', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'darwin')
  setArgv(t, ['node', 'setup-is-prompt-less.mts', '--fix'])

  state.existsSyncOverride = filePath => {
    if (filePath === '/opt/homebrew/bin/pinentry-mac') {
      return true
    }
    return realExistsSync(filePath)
  }
  state.spawnSyncHandler = call => {
    if (call.command === 'brew') {
      return { status: 1, stdout: '' }
    }
    if (call.command === 'gpg-connect-agent' || call.command === 'security') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: 'tok-xyz' },
    () => {
      main()
    },
  )

  const confPath = path.join(home, '.gnupg', 'gpg-agent.conf')
  const conf = realReadFileSync(confPath, 'utf8')
  assert.ok(conf.includes('pinentry-program /opt/homebrew/bin/pinentry-mac'))
  assert.equal(process.exitCode, 0)

  // Re-run --fix when everything is already satisfied -> no writes, no reload.
  logs.length = 0
  state.spawnSyncCalls.length = 0
  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: 'tok-xyz' },
    () => {
      main()
    },
  )
  assert.ok(logs.some(line => line.includes('nothing mechanical to change.')))
  assert.equal(
    state.spawnSyncCalls.some(c => c.command === 'gpg-connect-agent'),
    false,
  )
})

test('main() --fix on Linux skips pinentry-mac and passes with minimal setup', t => {
  const home = makeTempHome(t)
  const logs = captureLogs(t)
  mockHomeAndPlatform(t, home, 'linux')
  setArgv(t, ['node', 'setup-is-prompt-less.mts', '--fix'])

  // Lock .zshenv read-only first? Just ensure normal creation + chmod cleanup check.
  const zshenvPath = path.join(home, '.zshenv')
  writeFileSync(zshenvPath, 'export EXISTING=1\n', 'utf8')
  chmodSync(zshenvPath, 0o444)

  state.spawnSyncHandler = call => {
    if (call.command === 'gpg-connect-agent') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  withEnvSync(
    { SOCKET_API_KEY: undefined, SOCKET_API_TOKEN: 'tok-linux' },
    () => {
      main()
    },
  )

  assert.equal(process.exitCode, 0)
  assert.ok(logs.some(line => line.includes('(6/6 ok)')))
  assert.equal(
    state.spawnSyncCalls.some(c => c.command === 'brew'),
    false,
  )
})
