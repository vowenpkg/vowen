import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import { ScriptExit } from '../../../../../.vowen/scripts/process/script-result.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface InheritCall {
  args: string[]
  cmd: string
  cwd: string
}

interface PlaceholderMockState {
  browserToken: string | undefined
  inheritCalls: InheritCall[]
  inheritHandler: (cmd: string, args: string[], cwd: string) => Promise<number>
  logs: LogEntry[]
  scriptArgs: string[]
}

const SCRIPT_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/cargo/placeholder.mts',
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.cargoPlaceholderMocks')

const mockState: PlaceholderMockState = {
  browserToken: undefined,
  inheritCalls: [],
  inheritHandler: async () => 0,
  logs: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:placeholder-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoPlaceholderMocks')]
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            error: message => state.logs.push({ level: 'error', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            success: message => state.logs.push({ level: 'success', message }),
          }
          export function runInherit(cmd, args, cwd) {
            state.inheritCalls.push({ cmd, args, cwd })
            return state.inheritHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:placeholder-browser-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoPlaceholderMocks')]
          export async function readCratesBrowserToken() {
            return state.browserToken
          }
        `,
      }
    }
    if (url === 'mock:placeholder-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoPlaceholderMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/cargo/placeholder.mts',
      )
    ) {
      const map: Record<string, string> = {
        '../../process/script-output.mts': 'mock:placeholder-script-output',
        '../shared.mts': 'mock:placeholder-shared',
        './browser/store.mts': 'mock:placeholder-browser-store',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PLACEHOLDER_DESCRIPTION,
  PLACEHOLDER_VERSION,
  assemblePlaceholderDir,
  buildPlaceholderCargoToml,
  buildPlaceholderLibRs,
  cargoTokenProblem,
  formatSummary,
  isValidCrateName,
  main,
  parseArgs,
  resolveCratesToken,
  runPlaceholder,
} = await import('../../../../../.vowen/scripts/registry/cargo/placeholder.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.browserToken = undefined
  mockState.inheritCalls.length = 0
  mockState.inheritHandler = async () => 0
  mockState.logs.length = 0
  mockState.scriptArgs = []
}

test('cargoTokenProblem validates token shape without leaking secrets', () => {
  assert.equal(cargoTokenProblem(''), 'is empty')
  assert.equal(
    cargoTokenProblem('! pbpaste | cargo login'),
    "begins with '!' — a chat-copied shell command, not a token",
  )
  assert.equal(
    cargoTokenProblem('cio123 456'),
    'contains whitespace — pasted command text, not a token',
  )
  assert.equal(
    cargoTokenProblem('npm_12345'),
    "lacks the crates.io 'cio' prefix",
  )
  assert.equal(cargoTokenProblem('cioValidToken123'), undefined)
})

test('resolveCratesToken checks env, browser token, and ~/.cargo/credentials.toml', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-home-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetMocks()
  assert.equal(
    await resolveCratesToken({ CARGO_REGISTRY_TOKEN: 'cioFromEnv' }, dir),
    'cioFromEnv',
  )

  mockState.browserToken = 'cioFromKeychain'
  assert.equal(
    await resolveCratesToken({ CARGO_REGISTRY_TOKEN: '' }, dir),
    'cioFromKeychain',
  )

  mockState.browserToken = undefined
  assert.equal(await resolveCratesToken({}, dir), undefined)

  const cargoDir = path.join(dir, '.cargo')
  mkdirSync(cargoDir, { recursive: true })
  const credFile = path.join(cargoDir, 'credentials.toml')

  writeFileSync(credFile, '[registry]\ntoken = ""\n')
  assert.equal(await resolveCratesToken({}, dir), undefined)

  writeFileSync(
    credFile,
    '[registry]\n  token = "cioFromToml"\nother = "ignored"\n',
  )
  assert.equal(await resolveCratesToken({}, dir), 'cioFromToml')
})

test('pure manifest, lib.rs, validation, and summary helpers produce expected output', () => {
  const withoutRepo = buildPlaceholderCargoToml('my-crate', {
    description: PLACEHOLDER_DESCRIPTION,
  })
  assert.match(withoutRepo, /name = "my-crate"/)
  assert.match(withoutRepo, new RegExp(`version = "${PLACEHOLDER_VERSION}"`))
  assert.doesNotMatch(withoutRepo, /repository =/)

  const withRepo = buildPlaceholderCargoToml('my-crate', {
    description: 'desc',
    repository: 'https://github.com/example-org/vowen',
  })
  assert.match(
    withRepo,
    /repository = "https:\/\/github\.com\/example-org\/vowen"/,
  )

  const libRs = buildPlaceholderLibRs('my-crate')
  assert.match(libRs, /reserving `my-crate` on crates\.io/)
  assert.ok(libRs.endsWith('\n'))

  assert.equal(isValidCrateName(123 as unknown as string), false)
  assert.equal(isValidCrateName(''), false)
  assert.equal(isValidCrateName('a'.repeat(65)), false)
  assert.equal(isValidCrateName('a'.repeat(64)), true)
  assert.equal(isValidCrateName(' spaced'), false)
  assert.equal(isValidCrateName('1bad'), false)
  assert.equal(isValidCrateName('-bad'), false)
  assert.equal(isValidCrateName('bad.name'), false)
  assert.equal(isValidCrateName('good_crate-1'), true)

  const results = [
    { name: 'a', status: 'published' as const },
    { name: 'b', status: 'planned' as const },
    { name: 'c', status: 'skipped' as const },
    { name: 'd', status: 'failed' as const },
  ]
  assert.equal(
    formatSummary(results, { apply: false }),
    'Placeholder dry-run summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
  assert.equal(
    formatSummary(results, { apply: true }),
    'Placeholder publish summary: 1 published, 1 planned, 1 skipped, 1 failed.',
  )
})

test('assemblePlaceholderDir creates isolated Cargo.toml and src/lib.rs', async t => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-base-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))

  const dir = await assemblePlaceholderDir('my-crate', baseDir)
  assert.equal(existsSync(path.join(dir, 'Cargo.toml')), true)
  assert.equal(existsSync(path.join(dir, 'src', 'lib.rs')), true)
  assert.match(
    readFileSync(path.join(dir, 'Cargo.toml'), 'utf8'),
    /name = "my-crate"/,
  )
  assert.match(
    readFileSync(path.join(dir, 'src', 'lib.rs'), 'utf8'),
    /my-crate/,
  )
})

test('runPlaceholder handles dry-run, apply, invalid names, errors, and default helpers', async t => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-run-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))

  // 1. Dry-run with invalid name + valid name + injected dirs
  resetMocks()
  const removed: string[] = []
  const dryResults = await runPlaceholder(
    { apply: false, names: ['1invalid', 'valid-crate'] },
    {
      assembleDir: async name => path.join(baseDir, name),
      removeDir: async dir => {
        removed.push(dir)
      },
    },
  )
  assert.deepEqual(dryResults, [
    { detail: 'invalid crate name', name: '1invalid', status: 'skipped' },
    { name: 'valid-crate', status: 'planned' },
  ])
  assert.deepEqual(removed, [path.join(baseDir, 'valid-crate')])

  // 2. Apply mode: success, non-zero exit, assemble throw, publish throw
  resetMocks()
  const cleaned: string[] = []
  const applyResults = await runPlaceholder(
    {
      apply: true,
      names: ['ok-crate', 'fail-exit', 'fail-assemble', 'fail-throw'],
    },
    {
      assembleDir: async name => {
        if (name === 'fail-assemble') {
          throw new Error('disk full')
        }
        return path.join(baseDir, name)
      },
      publishExec: async dir => {
        if (dir.endsWith('fail-exit')) {
          return 101
        }
        if (dir.endsWith('fail-throw')) {
          throw new Error('spawn crashed')
        }
        return 0
      },
      removeDir: async dir => {
        cleaned.push(dir)
      },
    },
  )
  assert.deepEqual(applyResults, [
    { name: 'ok-crate', status: 'published' },
    {
      detail: 'cargo publish exited 101',
      name: 'fail-exit',
      status: 'failed',
    },
    { detail: 'disk full', name: 'fail-assemble', status: 'failed' },
    { detail: 'spawn crashed', name: 'fail-throw', status: 'failed' },
  ])
  assert.deepEqual(cleaned, [
    path.join(baseDir, 'ok-crate'),
    path.join(baseDir, 'fail-exit'),
    path.join(baseDir, 'fail-throw'),
  ])

  // 3. Default assemblePlaceholderDir + defaultRemoveDir + defaultPublishExec
  resetMocks()
  const defaultResults = await runPlaceholder({
    apply: true,
    names: ['default-crate'],
  })
  assert.deepEqual(defaultResults, [
    { name: 'default-crate', status: 'published' },
  ])
  assert.equal(mockState.inheritCalls.length, 1)
  assert.equal(mockState.inheritCalls[0]?.cmd, 'cargo')
  assert.equal(mockState.inheritCalls[0]?.args[0], 'publish')
  assert.equal(mockState.inheritCalls[0]?.args[1], '--allow-dirty')
  assert.equal(mockState.inheritCalls[0]?.args[2], '--manifest-path')
  // Temp dir was cleaned up by defaultRemoveDir -> safeDelete
  assert.equal(existsSync(mockState.inheritCalls[0]!.cwd), false)
})

test('parseArgs parses flags/names and aborts on unknown flag or missing names', () => {
  resetMocks()
  assert.deepEqual(parseArgs(['crate-a', 'crate-b']), {
    apply: false,
    names: ['crate-a', 'crate-b'],
  })
  assert.deepEqual(parseArgs(['crate-a', '--apply', 'crate-b']), {
    apply: true,
    names: ['crate-a', 'crate-b'],
  })

  assert.throws(
    () => parseArgs(['--bogus', 'crate-a']),
    (err: unknown) => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Unknown flag: --bogus'),
    ),
  )

  resetMocks()
  assert.throws(
    () => parseArgs(['--apply']),
    (err: unknown) => err instanceof ScriptExit && err.exitCode === 1,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Usage: placeholder <name...> [--apply]'),
    ),
  )
})

test('main handles dry-run, missing/invalid auth preflight, and apply pass/fail', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Dry-run skips auth preflight
  resetMocks()
  process.exitCode = undefined
  mockState.scriptArgs = ['my-dry-crate']
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(mockState.logs.some(l => l.message.includes('1 name(s) [dry-run]')))

  // 2. Apply mode with missing token (empty HOME + no env + no browser token)
  const emptyHome = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-placeholder-noauth-'),
  )
  t.after(() => rmSync(emptyHome, { recursive: true, force: true }))
  await withEnv(
    { CARGO_REGISTRY_TOKEN: undefined, HOME: emptyHome },
    async () => {
      resetMocks()
      process.exitCode = undefined
      mockState.scriptArgs = ['my-crate', '--apply']
      await main()
      assert.equal(process.exitCode, 1)
      assert.ok(
        mockState.logs.some(
          l => l.level === 'fail' && l.message.includes('the token is missing'),
        ),
      )

      // 3. Apply mode with malformed token
      resetMocks()
      process.exitCode = undefined
      mockState.browserToken = 'bad-token'
      mockState.scriptArgs = ['my-crate', '--apply']
      await main()
      assert.equal(process.exitCode, 1)
      assert.ok(
        mockState.logs.some(
          l =>
            l.level === 'fail' &&
            l.message.includes("lacks the crates.io 'cio' prefix"),
        ),
      )

      // 4. Apply mode with valid token and cargo publish failure -> exitCode = 1
      resetMocks()
      process.exitCode = undefined
      mockState.browserToken = 'cioValidToken'
      mockState.inheritHandler = async () => 1
      mockState.scriptArgs = ['my-crate', '--apply']
      await main()
      assert.equal(process.exitCode, 1)
      assert.ok(
        mockState.logs.some(l => l.message.includes('1 name(s) [apply]')),
      )

      // 5. Apply mode with valid token and cargo publish success -> exitCode unchanged
      resetMocks()
      process.exitCode = undefined
      mockState.browserToken = 'cioValidToken'
      mockState.inheritHandler = async () => 0
      mockState.scriptArgs = ['my-crate', '--apply']
      await main()
      assert.equal(process.exitCode, undefined)
    },
  )
})

test('CLI entrypoint answers --describe, --help, and dry-run execution when run directly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-placeholder-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'placeholder.mts')
  assert.match(manifest.description, /crates\.io name reservations/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/registry\/cargo\/placeholder\.mts/,
  )

  const sharedMock = path.join(dir, 'shared-mock.mjs')
  const storeMock = path.join(dir, 'store-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    sharedMock,
    `import process from 'node:process'
export const logger = {
  log: m => process.stdout.write(m + '\\n'),
  warn: m => process.stderr.write(m + '\\n'),
  error: m => process.stderr.write(m + '\\n'),
  fail: m => process.stderr.write(m + '\\n'),
  success: m => process.stdout.write(m + '\\n'),
}
export async function runInherit() { return 0 }
`,
  )
  writeFileSync(
    storeMock,
    'export async function readCratesBrowserToken() { return undefined }\n',
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === targetUrl) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(sharedMock).href)} }
      }
      if (specifier === './browser/store.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(storeMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliDryRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'my-cli-crate'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliDryRun.status, 0, cliDryRun.stderr)
  assert.match(
    cliDryRun.stdout,
    /Placeholder dry-run summary: 0 published, 1 planned, 0 skipped, 0 failed\./,
  )
})
