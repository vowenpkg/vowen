import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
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
import { fileURLToPath, pathToFileURL } from 'node:url'

interface AddMockState {
  curlSha512Handler: (url: string) => string | undefined
  fetchGitHubHandler: (url: string, options?: unknown) => Promise<unknown>
  fetchNpmIntegrityHandler: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
  repoRoot: string
}

const defaultRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-add-root-'))

const MOCK_KEY = Symbol.for('vowen.test.addMocks')
const mockState: AddMockState = {
  curlSha512Handler: () => undefined,
  fetchGitHubHandler: async () => {
    throw new Error('unexpected fetchGitHub call')
  },
  fetchNpmIntegrityHandler: async () => undefined,
  repoRoot: defaultRepoRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SOAK_RULES_URL = pathToFileURL(
  path.resolve('.vowen/scripts/soak/rules.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:add-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.addMocks')]
          export function curlSha512(url) {
            return state.curlSha512Handler(url)
          }
          export function fetchNpmVersionIntegrity(name, version) {
            return state.fetchNpmIntegrityHandler(name, version)
          }
          export function hexToSri(hex) {
            return 'sha512-' + Buffer.from(hex, 'hex').toString('base64')
          }
        `,
      }
    }
    if (url === 'mock:add-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.addMocks')]
          export function fetchGitHub(url, options) {
            return state.fetchGitHubHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:add-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.addMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (specifier === '../soak-rules.mts') {
      return { shortCircuit: true, url: SOAK_RULES_URL }
    }
    if (context.parentURL?.endsWith('/.vowen/scripts/external-tools/add.mts')) {
      if (specifier === './update.mts') {
        return { shortCircuit: true, url: 'mock:add-update' }
      }
      if (specifier === '../github/request.mts') {
        return { shortCircuit: true, url: 'mock:add-github-request' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:add-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildGithubEntry, buildNpmEntry, main, parseArgs } =
  await import('../../../../.vowen/scripts/external-tools/add.mts')

function captureWrites(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  })
  return { stdout, stderr }
}

test('buildGithubEntry builds verified GitHub release entries and rejects invalid inputs', () => {
  const hex = 'ab'.repeat(64)
  const sri = `sha512-${Buffer.from(hex, 'hex').toString('base64')}`

  const entry = buildGithubEntry(
    {
      repo: 'github:owner/tool',
      version: '1.2.3',
      tag: 'v1.2.3',
      platforms: { 'linux-x64': 'tool-linux-x64.tar.gz' },
      description: 'Sample tool',
      origin: 'gh-asset',
      binaryName: 'tool-bin',
    },
    {
      curlSha512: url => {
        assert.equal(
          url,
          'https://github.com/owner/tool/releases/download/v1.2.3/tool-linux-x64.tar.gz',
        )
        return hex
      },
      hexToSri: h => `sha512-${Buffer.from(h, 'hex').toString('base64')}`,
    },
  )

  assert.deepEqual(entry, {
    version: '1.2.3',
    tag: 'v1.2.3',
    repository: 'github:owner/tool',
    origin: 'gh-asset',
    platforms: {
      'linux-x64': {
        asset: 'tool-linux-x64.tar.gz',
        integrity: sri,
      },
    },
    description: 'Sample tool',
    binaryName: 'tool-bin',
  })

  // Uses default deps and omits optional fields when not provided
  mockState.curlSha512Handler = () => hex
  const defaultEntry = buildGithubEntry({
    repo: 'owner/tool',
    version: '2.0.0',
    platforms: { 'darwin-arm64': 'tool-darwin.tar.gz' },
  })
  assert.equal(defaultEntry.tag, '2.0.0')
  assert.equal(defaultEntry.description, undefined)
  assert.equal(defaultEntry.binaryName, undefined)

  assert.throws(
    () =>
      buildGithubEntry({
        repo: 'owner/tool',
        version: '1.0.0',
        platforms: {},
      }),
    /at least one --platform/,
  )

  assert.throws(
    () =>
      buildGithubEntry(
        {
          repo: 'owner/tool',
          version: '1.0.0',
          platforms: { 'linux-x64': 'missing.tar.gz' },
        },
        { curlSha512: () => undefined },
      ),
    /asset fetch failed/,
  )

  assert.throws(
    () =>
      buildGithubEntry({
        repo: 'owner/tool',
        version: '1.0.0',
        platforms: { 'linux-x64': 'tool.tar.gz' },
        origin: 'npm',
      }),
    /GitHub asset origin must be gh-asset/,
  )
})

test('buildNpmEntry builds npm entries and rejects missing registry integrity', async () => {
  const entry = await buildNpmEntry(
    {
      npmName: '@scope/pkg',
      version: '3.1.4',
      description: 'Scoped npm package',
    },
    {
      fetchNpmVersionIntegrity: async (name, version) => {
        assert.equal(name, '@scope/pkg')
        assert.equal(version, '3.1.4')
        return 'sha512-abc=='
      },
    },
  )

  assert.deepEqual(entry, {
    integrity: 'sha512-abc==',
    origin: 'npm',
    repository: 'npm:@scope/pkg',
    version: '3.1.4',
    description: 'Scoped npm package',
  })

  // Default dep without description
  mockState.fetchNpmIntegrityHandler = async () => 'sha512-def=='
  const minimal = await buildNpmEntry({ npmName: 'plain', version: '1.0.0' })
  assert.deepEqual(minimal, {
    integrity: 'sha512-def==',
    origin: 'npm',
    repository: 'npm:plain',
    version: '1.0.0',
  })

  mockState.fetchNpmIntegrityHandler = async () => undefined
  await assert.rejects(
    buildNpmEntry({ npmName: 'plain', version: '9.9.9' }),
    /npm integrity fetch failed for plain@9\.9\.9/,
  )
})

test('parseArgs parses all flags and rejects invalid arguments', t => {
  const parsed = parseArgs([
    'my-tool',
    '--target',
    'custom.json',
    '--repo',
    'owner/repo',
    '--npm',
    'pkg-name',
    '--version',
    '1.0.0',
    '--tag',
    'v1.0.0',
    '--description',
    'desc',
    '--origin',
    'gh-asset',
    '--binary-name',
    'mybin',
    '--platform',
    'linux-x64=tool=linux.tar.gz',
    '--auto-platform',
    '--apply',
  ])

  assert.deepEqual(parsed, {
    name: 'my-tool',
    target: 'custom.json',
    apply: true,
    repo: 'owner/repo',
    npm: 'pkg-name',
    version: '1.0.0',
    tag: 'v1.0.0',
    description: 'desc',
    origin: 'gh-asset',
    binaryName: 'mybin',
    platforms: { 'linux-x64': 'tool=linux.tar.gz' },
    autoPlatform: true,
  })

  // Default argv reads process.argv via getScriptArgs
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })
  process.argv = [
    'node',
    'add.mts',
    'cli-tool',
    '--npm',
    'x',
    '--version',
    '1.0.0',
  ]
  assert.equal(parseArgs().name, 'cli-tool')

  assert.throws(
    () => parseArgs(['tool', '--platform', 'no-equals']),
    /--platform expects <key>=<asset>/,
  )
  assert.throws(
    () => parseArgs(['tool', '--platform', '=missing-key']),
    /--platform expects <key>=<asset>/,
  )
  assert.throws(
    () => parseArgs(['tool', '--bogus']),
    /Unknown argument: --bogus/,
  )
  assert.throws(
    () => parseArgs(['tool', 'extra']),
    /Unexpected positional argument: extra/,
  )
  assert.throws(
    () => parseArgs(['tool', '--version']),
    /--version requires a value/,
  )
})

test('main validates option combinations and handles npm dry-run and --apply writes', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-add-npm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifestPath = path.join(dir, 'external-tools.json')
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ tools: { existing: { version: '0.1.0' } } }, null, 2)}\n`,
  )

  const { stdout, stderr } = captureWrites(t)

  // Validation failures
  assert.equal(await main([]), 1)
  assert.equal(await main(['tool']), 1)
  assert.equal(await main(['tool', '--version', '1.0.0']), 1)
  assert.equal(
    await main(['tool', '--version', '1.0.0', '--repo', 'a/b', '--npm', 'pkg']),
    1,
  )
  assert.match(stderr.join(''), /requires a tool name/)

  // Tool already exists
  mockState.fetchNpmIntegrityHandler = async () => 'sha512-aaa=='
  assert.equal(
    await main([
      'existing',
      '--npm',
      'existing-pkg',
      '--version',
      '1.0.0',
      '--target',
      manifestPath,
    ]),
    1,
  )
  assert.match(stderr.join(''), /already exists/)

  // Dry run does not modify file
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })
  process.argv = [
    'node',
    'add.mts',
    'new-npm',
    '--npm',
    'new-pkg',
    '--version',
    '2.0.0',
    '--target',
    manifestPath,
  ]
  assert.equal(await main(), 0)
  assert.match(stdout.join(''), /Would add "new-npm"/)
  assert.match(stdout.join(''), /Dry run\. Pass --apply to write\./)
  assert.equal(
    (
      JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        tools: Record<string, unknown>
      }
    ).tools['new-npm'],
    undefined,
  )

  // --apply writes entry cleanly
  assert.equal(
    await main([
      'new-npm',
      '--npm',
      'new-pkg',
      '--version',
      '2.0.0',
      '--target',
      manifestPath,
      '--apply',
    ]),
    0,
  )
  assert.match(stdout.join(''), /Adding "new-npm"/)
  assert.match(stdout.join(''), /Wrote /)
  const saved = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    tools: Record<string, { version: string; repository: string }>
  }
  assert.equal(saved.tools['new-npm']?.version, '2.0.0')
  assert.equal(saved.tools['new-npm']?.repository, 'npm:new-pkg')
})

test('main --auto-platform resolves assets, reports installers/ambiguities, and handles errors', async t => {
  const dir = defaultRepoRoot
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const defaultManifest = path.join(
    dir,
    '.config',
    'repo',
    'external-tools.json',
  )
  mkdirSync(path.dirname(defaultManifest), { recursive: true })
  writeFileSync(defaultManifest, `${JSON.stringify({ tools: {} }, null, 2)}\n`)

  const { stdout, stderr } = captureWrites(t)
  const hex = 'cd'.repeat(64)
  mockState.curlSha512Handler = () => hex

  // fetchGitHub throws -> handled as fetch failure
  mockState.fetchGitHubHandler = async () => {
    throw new Error('network error')
  }
  assert.equal(
    await main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--auto-platform',
    ]),
    1,
  )
  assert.match(stderr.join(''), /could not fetch release assets/)

  // Invalid release shape -> fetch failure
  mockState.fetchGitHubHandler = async () => ({ assets: 'not-an-array' })
  assert.equal(
    await main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--auto-platform',
    ]),
    1,
  )

  // Invalid asset metadata throws
  mockState.fetchGitHubHandler = async () => ({ assets: [{ name: 123 }] })
  await assert.rejects(
    main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--auto-platform',
    ]),
    /Invalid GitHub asset metadata/,
  )

  // No mappable assets
  mockState.fetchGitHubHandler = async () => ({
    assets: [{ name: 'checksums.txt' }, { name: 'tool-linux-amd64.deb' }],
  })
  assert.equal(
    await main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--auto-platform',
    ]),
    1,
  )
  assert.match(stderr.join(''), /found no mappable assets/)

  // Ambiguous candidates for same platform
  mockState.fetchGitHubHandler = async () => ({
    assets: [
      { name: 'tool-linux-amd64.tar.gz' },
      { name: 'tool-linux-x86_64.zip' },
    ],
  })
  assert.equal(
    await main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--auto-platform',
    ]),
    1,
  )
  assert.match(stderr.join(''), /found more than one asset for a platform/)
  assert.match(
    stdout.join(''),
    /linux-x64: tool-linux-amd64\.tar\.gz, tool-linux-x86_64\.zip/,
  )

  // Explicit --platform overrides ambiguity, maps remaining platforms, skips installers, and uses default REPO_ROOT target
  mockState.fetchGitHubHandler = async () => ({
    assets: [
      { name: 'README.md' },
      { name: 'tool-linux-amd64.deb' },
      { name: 'tool-linux-amd64.tar.gz' },
      { name: 'tool-linux-x86_64.zip' },
      { name: 'tool-darwin-arm64.tar.gz' },
    ],
  })
  assert.equal(
    await main([
      'gh-tool',
      '--repo',
      'owner/gh-tool',
      '--version',
      '1.0.0',
      '--platform',
      'linux-x64=tool-linux-amd64.tar.gz',
      '--auto-platform',
      '--apply',
    ]),
    0,
  )
  const out = stdout.join('')
  assert.match(out, /--auto-platform mapped 2 platform\(s\):/)
  assert.match(out, /darwin-arm64 -> tool-darwin-arm64\.tar\.gz/)
  assert.match(out, /skipped 1 installer package\(s\): tool-linux-amd64\.deb/)
  const saved = JSON.parse(readFileSync(defaultManifest, 'utf8')) as {
    tools: Record<string, { platforms: Record<string, { asset: string }> }>
  }
  assert.equal(
    saved.tools['gh-tool']?.platforms['linux-x64']?.asset,
    'tool-linux-amd64.tar.gz',
  )
  assert.equal(
    saved.tools['gh-tool']?.platforms['darwin-arm64']?.asset,
    'tool-darwin-arm64.tar.gz',
  )
})

test('CLI entrypoint responds to --describe and --help via import.meta.main', t => {
  hooks.deregister()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-add-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hookPath = path.join(dir, 'soak-hook.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, next) {
    if (specifier === '../soak-rules.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(SOAK_RULES_URL)} }
    }
    return next(specifier, ctx)
  },
})
`,
  )
  const scriptPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/external-tools/add.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(
    process.execPath,
    ['--import', hookPath, scriptPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0)
  assert.match(result.stdout, /create a new external-tools entry/)
})
