import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as EditModule from '../../../../.vowen/scripts/external-tools/edit.mts'
import type { Tool } from '../../../../.vowen/scripts/external-tools/update.mts'

const EDIT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/edit.mts',
    import.meta.url,
  ),
)
const EDIT_URL = pathToFileURL(EDIT_PATH).href
const SCRIPTS_DIR = path.resolve(path.dirname(EDIT_PATH), '..')

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

interface EditMockState {
  curlSha512: (url: string) => string | undefined
  errors: string[]
  resolveTargets:
    | ((options?: { target?: string | undefined }) => string[])
    | undefined
  scriptArgs: string[]
  stdout: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsEditMocks')
const mockState: EditMockState = {
  curlSha512: () => undefined,
  errors: [],
  resolveTargets: undefined,
  scriptArgs: [],
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?edit-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsEditMocks')]
const loggerProxy = {
  info(message) {},
  log(message) {},
  warn(message) {},
  error(message) { state.errors.push(message) },
  fail(message) { state.errors.push(message) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs() {
  return state.scriptArgs
}
export function writeScriptStdout(chunk) {
  state.stdout.push(String(chunk))
  return true
}
export const writeScriptStderr = real.writeScriptStderr
export const scriptStdio = real.scriptStdio
`,
  ],
  [
    `${scriptUrl('external-tools/_shared.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('external-tools/_shared.mts')}'
const state = globalThis[Symbol.for('vowen.test.externalToolsEditMocks')]
export const loadManifest = real.loadManifest
export const relPath = real.relPath
export const requireValue = real.requireValue
export function resolveTargets(options) {
  return state.resolveTargets
    ? state.resolveTargets(options)
    : real.resolveTargets(options)
}
`,
  ],
  [
    `${scriptUrl('external-tools/update.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.externalToolsEditMocks')]
export function hexToSri(hex) {
  return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
}
export function curlSha512(url) {
  return state.curlSha512(url)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === EDIT_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { computeEdit, main, parseArgs } = (await import(
  EDIT_URL
)) as typeof EditModule

function resetMocks(): void {
  mockState.curlSha512 = () => undefined
  mockState.errors = []
  mockState.resolveTargets = undefined
  mockState.scriptArgs = []
  mockState.stdout = []
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-external-tools-edit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeTool(overrides: Record<string, unknown> = {}): Tool {
  return {
    description: 'Old description',
    origin: 'gh-asset',
    platforms: {
      'darwin-arm64': {
        asset: 'tool-darwin-arm64.tar.gz',
        integrity: 'sha512-olddarwinintegrity==',
      },
    },
    repository: 'github:acme/tool',
    tag: 'v1.0.0',
    version: '1.0.0',
    ...overrides,
  } as unknown as Tool
}

test('parseArgs parses all flags, default scriptArgs, and rejects bad inputs', () => {
  resetMocks()
  mockState.scriptArgs = [
    'ripgrep',
    '--target',
    'manifest.json',
    '--apply',
    '--description',
    'Fast search',
    '--version',
    '14.1.0',
    '--note',
    'first note',
    '--notes',
    'second note',
    '--origin',
    'gh-asset',
    '--repository',
    'github:BurntSushi/ripgrep',
    '--binary-name',
    'rg',
    '--tag',
    '14.1.0',
    '--platform',
    'linux-x64',
    '--integrity',
    'sha512-abc',
    '--sha',
    'aa',
    '--soak-bypass',
    '14.1.0=2026-01-01=2026-01-08',
    '--version-date',
    '2026-01-01',
    '--clear-soak-bypass',
    '--set-platform',
    'darwin-arm64=rg-arm64.tar.gz',
  ]

  const parsed = parseArgs()
  assert.equal(parsed.name, 'ripgrep')
  assert.equal(parsed.target, 'manifest.json')
  assert.equal(parsed.apply, true)
  assert.equal(parsed.description, 'Fast search')
  assert.equal(parsed.version, '14.1.0')
  assert.deepEqual(parsed.notes, ['first note', 'second note'])
  assert.equal(parsed.origin, 'gh-asset')
  assert.equal(parsed.repository, 'github:BurntSushi/ripgrep')
  assert.equal(parsed.binaryName, 'rg')
  assert.equal(parsed.tag, '14.1.0')
  assert.equal(parsed.platform, 'linux-x64')
  assert.equal(parsed.integrity, 'sha512-abc')
  assert.equal(parsed.sha, 'aa')
  assert.equal(parsed.soakBypass, '14.1.0=2026-01-01=2026-01-08')
  assert.equal(parsed.versionDate, '2026-01-01')
  assert.equal(parsed.clearSoakBypass, true)
  assert.equal(parsed.setPlatforms['darwin-arm64'], 'rg-arm64.tar.gz')

  assert.throws(
    () => parseArgs(['tool', '--set-platform', 'missing-equals']),
    /--set-platform expects <key>=<asset>/,
  )
  assert.throws(
    () => parseArgs(['tool', '--set-platform', '=empty-key']),
    /--set-platform expects <key>=<asset>/,
  )
  assert.throws(
    () => parseArgs(['tool', '--unknown-flag']),
    /Unknown argument: --unknown-flag/,
  )
  assert.throws(
    () => parseArgs(['tool', 'extra']),
    /Unexpected positional argument: extra/,
  )
  assert.throws(
    () => parseArgs(['tool', '--target']),
    /--target requires a value/,
  )
})

test('computeEdit applies scalar, notes, platform, soakBypass, and versionDate edits', () => {
  const baseTool = makeTool()
  const singleNoteEdit = computeEdit(baseTool, {
    binaryName: 'acme-bin',
    description: 'New desc',
    notes: ['https://example.com'],
    origin: 'npm',
    platform: 'darwin-arm64',
    integrity: 'sha512-newdarwinintegrity==',
    repository: 'npm:acme-tool',
    setPlatforms: {
      'darwin-arm64': {
        asset: 'tool-v2-darwin-arm64.tar.gz',
        integrity: 'sha512-replaced==',
      },
      'linux-x64': {
        asset: 'tool-v2-linux-x64.tar.gz',
        integrity: 'sha512-added==',
      },
    },
    soakBypass: '2.0.0=2026-01-02=2026-01-09',
    tag: 'v2.0.0',
    version: '2.0.0',
    versionDate: '2026-01-02',
  })

  assert.equal(singleNoteEdit.problem, undefined)
  assert.equal(singleNoteEdit.updated['description'], 'New desc')
  assert.equal(singleNoteEdit.updated['notes'], 'https://example.com')
  assert.equal(singleNoteEdit.updated['origin'], 'npm')
  assert.equal(singleNoteEdit.updated['repository'], 'npm:acme-tool')
  assert.equal(singleNoteEdit.updated['binaryName'], 'acme-bin')
  assert.equal(singleNoteEdit.updated['tag'], 'v2.0.0')
  assert.equal(singleNoteEdit.updated['version'], '2.0.0')
  assert.equal(singleNoteEdit.updated['versionDate'], '2026-01-02')
  assert.deepEqual(singleNoteEdit.updated['soakBypass'], {
    version: '2.0.0',
    published: '2026-01-02',
    removable: '2026-01-09',
  })
  assert.deepEqual(singleNoteEdit.updated['platforms'], {
    'darwin-arm64': {
      asset: 'tool-v2-darwin-arm64.tar.gz',
      integrity: 'sha512-newdarwinintegrity==',
    },
    'linux-x64': {
      asset: 'tool-v2-linux-x64.tar.gz',
      integrity: 'sha512-added==',
    },
  })
  assert.ok(singleNoteEdit.changes.includes('notes: set (1)'))
  assert.ok(singleNoteEdit.changes.includes('soakBypass: set'))
  assert.ok(singleNoteEdit.changes.includes('versionDate: 2026-01-02'))

  // Multi-note + creating platforms map from scratch + clearing existing soakBypass.
  const systemTool = makeTool({
    platforms: undefined,
    soakBypass: {
      version: '1.0.0',
      published: '2026-01-01',
      removable: '2026-01-08',
    },
  })
  const multiNoteEdit = computeEdit(systemTool, {
    clearSoakBypass: true,
    notes: ['note-a', 'note-b'],
    setPlatforms: {
      'linux-x64': {
        asset: 'tool-linux.tar.gz',
        integrity: 'sha512-linux==',
      },
    },
  })
  assert.equal(multiNoteEdit.problem, undefined)
  assert.deepEqual(multiNoteEdit.updated['notes'], ['note-a', 'note-b'])
  assert.equal('soakBypass' in multiNoteEdit.updated, false)
  assert.ok(multiNoteEdit.changes.includes('soakBypass: cleared'))
  assert.ok(multiNoteEdit.changes.includes('notes: set (2)'))

  // Clearing soakBypass when absent is a no-op.
  const noSoakEdit = computeEdit(makeTool(), { clearSoakBypass: true })
  assert.equal(noSoakEdit.problem, undefined)
  assert.deepEqual(noSoakEdit.changes, [])
})

test('computeEdit reports platform and soak-bypass problems cleanly', () => {
  const noPlatformsTool = makeTool({ platforms: undefined })
  assert.equal(
    computeEdit(noPlatformsTool, {
      platform: 'linux-x64',
      integrity: 'sha512-abc',
    }).problem,
    'entry has no platforms map (can\'t set platform "linux-x64")',
  )

  const missingPlatformTool = makeTool()
  assert.equal(
    computeEdit(missingPlatformTool, {
      platform: 'linux-x64',
      integrity: 'sha512-abc',
    }).problem,
    'entry has no platform "linux-x64"',
  )

  assert.equal(
    computeEdit(missingPlatformTool, {
      soakBypass: 'bad-format',
    }).problem,
    '--soak-bypass expects <version>=<published>=<removable>, got "bad-format"',
  )
})

test('main rejects invalid option combinations and failed --set-platform resolution', async () => {
  resetMocks()
  assert.equal(await main([]), 1)
  assert.match(mockState.errors[0]!, /edit requires a tool name/)

  resetMocks()
  assert.equal(
    await main([
      'tool',
      '--platform',
      'linux-x64',
      '--integrity',
      'sha512-a',
      '--sha',
      'aa',
    ]),
    1,
  )
  assert.match(mockState.errors[0]!, /pass only one of --integrity or --sha/)

  resetMocks()
  assert.equal(await main(['tool', '--platform', 'linux-x64']), 1)
  assert.match(mockState.errors[0]!, /must be given together/)

  resetMocks()
  assert.equal(await main(['tool', '--sha', 'aa']), 1)
  assert.match(mockState.errors[0]!, /must be given together/)

  resetMocks()
  assert.equal(await main(['tool']), 1)
  assert.match(mockState.errors[0]!, /nothing to change/)

  resetMocks()
  assert.equal(
    await main(['tool', '--set-platform', 'linux-x64=tool.tar.gz']),
    1,
  )
  assert.match(mockState.errors[0]!, /needs --repository/)

  resetMocks()
  assert.equal(
    await main([
      'tool',
      '--repository',
      'github:',
      '--set-platform',
      'linux-x64=tool.tar.gz',
    ]),
    1,
  )
  assert.match(mockState.errors[0]!, /needs --repository/)

  resetMocks()
  assert.equal(
    await main([
      'tool',
      '--repository',
      'github:acme/tool',
      '--set-platform',
      'linux-x64=tool.tar.gz',
    ]),
    1,
  )
  assert.match(mockState.errors[0]!, /needs --tag <t> \(or --version\)/)

  resetMocks()
  mockState.curlSha512 = () => undefined
  assert.equal(
    await main([
      'tool',
      '--repository',
      'github:acme/tool',
      '--version',
      '1.2.3',
      '--set-platform',
      'linux-x64=tool.tar.gz',
    ]),
    1,
  )
  assert.match(
    mockState.errors[0]!,
    /could not download or hash https:\/\/github\.com\/acme\/tool\/releases\/download\/1\.2\.3\/tool\.tar\.gz/,
  )
})

test('main handles missing manifests, missing tools, dry-run, partial problems, and --apply', async t => {
  const dir = createTempDir(t)
  const badJsonPath = path.join(dir, 'bad.json')
  const noToolsManifestPath = path.join(dir, 'no-tools.json')
  const emptyManifestPath = path.join(dir, 'empty.json')
  const noPlatformManifestPath = path.join(dir, 'no-platform.json')
  const validManifestPath = path.join(dir, 'valid.json')

  writeFileSync(badJsonPath, '{not valid json')
  writeFileSync(noToolsManifestPath, JSON.stringify({}, null, 2) + '\n')
  writeFileSync(
    emptyManifestPath,
    JSON.stringify({ tools: {} }, null, 2) + '\n',
  )
  writeFileSync(
    noPlatformManifestPath,
    JSON.stringify(
      {
        tools: {
          demo: {
            origin: 'gh-asset',
            version: '1.0.0',
            platforms: {
              'linux-x64': {
                asset: 'demo-linux.tar.gz',
                integrity: 'sha512-oldlinux==',
              },
            },
          },
        },
      },
      null,
      2,
    ) + '\n',
  )
  const initialValidContent =
    JSON.stringify(
      {
        description: 'Test manifest',
        tools: {
          demo: {
            description: 'Demo tool',
            origin: 'gh-asset',
            repository: 'github:acme/demo',
            tag: 'v1.0.0',
            version: '1.0.0',
            platforms: {
              'darwin-arm64': {
                asset: 'demo-darwin.tar.gz',
                integrity: 'sha512-olddarwin==',
              },
            },
          },
        },
      },
      null,
      2,
    ) + '\n'
  writeFileSync(validManifestPath, initialValidContent)

  // Missing tool across target manifests returns 1.
  resetMocks()
  mockState.resolveTargets = () => [
    path.join(dir, 'nonexistent.json'),
    badJsonPath,
    noToolsManifestPath,
    emptyManifestPath,
  ]
  mockState.scriptArgs = ['missing-tool', '--description', 'Updated']
  assert.equal(await main(), 1)
  assert.match(mockState.errors[0]!, /Tool "missing-tool" not found/)

  // Dry-run across multiple manifests where one has a platform problem returns 1 and writes nothing.
  resetMocks()
  mockState.resolveTargets = () => [noPlatformManifestPath, validManifestPath]
  const shaHex = 'ab'.repeat(64)
  const partialCode = await main([
    'demo',
    '--platform',
    'darwin-arm64',
    '--sha',
    shaHex,
  ])
  assert.equal(partialCode, 1)
  assert.match(mockState.errors[0]!, /entry has no platform "darwin-arm64"/)
  assert.match(mockState.stdout.join(''), /would edit "demo"/)
  assert.match(mockState.stdout.join(''), /Dry run\. Pass --apply to write\./)
  assert.equal(readFileSync(validManifestPath, 'utf8'), initialValidContent)

  // --apply with --set-platform and --target writes the single target manifest cleanly.
  resetMocks()
  mockState.curlSha512 = url => {
    assert.equal(
      url,
      'https://github.com/acme/demo/releases/download/v2.0.0/demo-linux-x64.tar.gz',
    )
    return shaHex
  }
  const applyCode = await main([
    'demo',
    '--target',
    validManifestPath,
    '--repository',
    'github:acme/demo',
    '--tag',
    'v2.0.0',
    '--version',
    '2.0.0',
    '--set-platform',
    'linux-x64=demo-linux-x64.tar.gz',
    '--apply',
  ])
  assert.equal(applyCode, 0)
  const out = mockState.stdout.join('')
  assert.match(out, /\(edit "demo"\)/)
  assert.match(out, /Wrote /)

  const written = JSON.parse(readFileSync(validManifestPath, 'utf8')) as {
    tools: Record<
      string,
      {
        version: string
        tag: string
        platforms: Record<string, { asset: string; integrity: string }>
      }
    >
  }
  assert.equal(written.tools['demo']!.version, '2.0.0')
  assert.equal(written.tools['demo']!.tag, 'v2.0.0')
  assert.equal(
    written.tools['demo']!.platforms['linux-x64']!.asset,
    'demo-linux-x64.tar.gz',
  )
  assert.match(
    written.tools['demo']!.platforms['linux-x64']!.integrity,
    /^sha512-/,
  )

  // --apply with a failing manifest alongside a succeeding manifest still writes the valid one and exits 1.
  resetMocks()
  mockState.resolveTargets = () => [noPlatformManifestPath, validManifestPath]
  const mixedApplyCode = await main([
    'demo',
    '--platform',
    'darwin-arm64',
    '--integrity',
    'sha512-updateddarwin==',
    '--apply',
  ])
  assert.equal(mixedApplyCode, 1)
  const writtenAgain = JSON.parse(readFileSync(validManifestPath, 'utf8')) as {
    tools: Record<string, { platforms: Record<string, { integrity: string }> }>
  }
  assert.equal(
    writtenAgain.tools['demo']!.platforms['darwin-arm64']!.integrity,
    'sha512-updateddarwin==',
  )

  // Dry-run with no problems returns 0.
  resetMocks()
  assert.equal(
    await main([
      'demo',
      '--target',
      validManifestPath,
      '--description',
      'Dry run check',
    ]),
    0,
  )
})

test('CLI entrypoint handles --describe and dry-run edits via --import registerHooks', t => {
  const dir = createTempDir(t)
  const manifestPath = path.join(dir, 'manifest.json')
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        tools: {
          demo: {
            description: 'Initial',
            origin: 'npm',
            repository: 'npm:demo',
            version: '1.0.0',
          },
        },
      },
      null,
      2,
    ) + '\n',
  )

  const preloadPath = path.join(dir, 'preload.mjs')
  const updateUrl = scriptUrl('external-tools/update.mts')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const mockUrl = ${JSON.stringify(`${updateUrl}?cli-mock=1`)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === ${JSON.stringify(updateUrl)}) {
      return { ...resolved, url: mockUrl }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function hexToSri(hex) {
            return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
          }
          export function curlSha512() {
            return undefined
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, EDIT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /set fields on an existing external-tools entry/,
  )

  const dryRunResult = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(preloadPath).href,
      EDIT_PATH,
      'demo',
      '--target',
      manifestPath,
      '--description',
      'CLI dry run',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(dryRunResult.status, 0, dryRunResult.stderr)
  assert.match(dryRunResult.stdout, /would edit "demo"/)
  assert.match(dryRunResult.stdout, /Dry run\. Pass --apply to write\./)
})
