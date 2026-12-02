import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

interface DispatchMockState {
  layoutOverride: NpmWorkspaceLayout | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.publishDispatchContextMocks')
const mockState: DispatchMockState = {
  layoutOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realWorkspaceUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/workspace.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-dispatch-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realWorkspace from ${JSON.stringify(realWorkspaceUrl)}
          const state = globalThis[Symbol.for('vowen.test.publishDispatchContextMocks')]
          export function resolveNpmWorkspaceLayout(rootPath) {
            if (state.layoutOverride !== undefined) {
              return state.layoutOverride
            }
            return realWorkspace.resolveNpmWorkspaceLayout(rootPath)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './workspace.mts' &&
      context.parentURL?.endsWith('/publish-dispatch-context.mts')
    ) {
      return { shortCircuit: true, url: 'mock:publish-dispatch-workspace' }
    }
    return nextResolve(specifier, context)
  },
})

const { assertNpmPublishTaskName, main, resolveNpmDispatchPublishContext } =
  await import('../../../../../.vowen/scripts/registry/npm/publish-dispatch-context.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function makeTempPackage(
  t: test.TestContext,
  manifest: Record<string, unknown>,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dispatch-ctx-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
  return dir
}

test('assertNpmPublishTaskName accepts matching name and reports clear mismatch', () => {
  const context = {
    packageName: '@vowen/demo',
    taskName: 'Demo publish' as const,
  }
  assert.doesNotThrow(() => assertNpmPublishTaskName('Demo publish', context))
  assert.throws(
    () => assertNpmPublishTaskName('Other publish', context),
    /Saw Other publish; wanted Demo publish/,
  )
  assert.throws(
    () => assertNpmPublishTaskName('', context),
    /Saw no name; wanted Demo publish/,
  )
})

test('resolveNpmDispatchPublishContext uses local layout when repo omitted or matches current repo', async t => {
  const dir = makeTempPackage(t, {
    name: '@vowen/local-pkg',
    repository: 'https://github.com/ExampleOrg/example-repo',
    version: '1.0.0',
  })

  const defaultResolved = await resolveNpmDispatchPublishContext({ cwd: dir })
  assert.deepEqual(defaultResolved, {
    packageName: '@vowen/local-pkg',
    taskName: 'Local-pkg publish',
  })

  const caseMatched = await resolveNpmDispatchPublishContext({
    cwd: dir,
    repository: 'exampleorg/EXAMPLE-REPO',
  })
  assert.deepEqual(caseMatched, {
    packageName: '@vowen/local-pkg',
    taskName: 'Local-pkg publish',
  })

  const injectedLayout = await resolveNpmDispatchPublishContext(
    { cwd: '/unused' },
    {
      resolveLayout: () => ({
        kind: 'single',
        main: undefined,
        packages: [],
        repository: undefined,
        rootPath: '/unused',
        subject: undefined,
        versionSource: {
          name: 'custom-pkg.node',
          relManifestPath: 'package.json',
          version: '1.0.0',
        },
      }),
    },
  )
  assert.deepEqual(injectedLayout, {
    packageName: 'custom-pkg.node',
    taskName: 'Custom-pkg publish',
  })
})

test('resolveNpmDispatchPublishContext rejects missing revision slug and invalid repository format', async () => {
  await assert.rejects(
    resolveNpmDispatchPublishContext(
      { cwd: '/tmp', revision: 'abc1234' },
      { currentRepository: () => undefined },
    ),
    /Publish repository cannot be resolved/,
  )

  await assert.rejects(
    resolveNpmDispatchPublishContext({
      cwd: '/tmp',
      repository: 'not-a-slug',
    }),
    /Publish repository is invalid/,
  )
})

test('resolveNpmDispatchPublishContext resolves public, redirected, and private remote manifests', async () => {
  const readCalls: Array<{
    member: { owner: string; name: string }
    file: string
    options: { revision: string } | undefined
  }> = []

  const publicFromRevision = await resolveNpmDispatchPublishContext(
    { cwd: '/tmp', revision: 'main' },
    {
      currentRepository: () => 'vowen-org/sample',
      readRemote: async (member, file, options) => {
        readCalls.push({ member, file, options })
        return {
          status: 'found',
          text: JSON.stringify({ name: '@vowen/remote-pkg' }),
        }
      },
    },
  )
  assert.deepEqual(publicFromRevision, {
    packageName: '@vowen/remote-pkg',
    taskName: 'Remote-pkg publish',
  })
  assert.deepEqual(readCalls, [
    {
      member: { owner: 'vowen-org', name: 'sample' },
      file: 'package.json',
      options: { revision: 'main' },
    },
  ])

  const redirectedFiles: string[] = []
  const redirectedContext = await resolveNpmDispatchPublishContext(
    { cwd: '/tmp', repository: 'vowen-org/redirected' },
    {
      currentRepository: () => 'vowen-org/other',
      readRemote: async (_member, file, options) => {
        redirectedFiles.push(file)
        assert.equal(options, undefined)
        if (file === 'package.json') {
          return {
            status: 'found',
            text: JSON.stringify({
              private: true,
              publishConfig: { directory: './dist' },
            }),
          }
        }
        return {
          status: 'found',
          text: JSON.stringify({ name: 'dist-pkg' }),
        }
      },
    },
  )
  assert.deepEqual(redirectedFiles, ['package.json', 'dist/package.json'])
  assert.deepEqual(redirectedContext, {
    packageName: 'dist-pkg',
    taskName: 'Dist-pkg publish',
  })

  const workspaceContext = await resolveNpmDispatchPublishContext(
    { cwd: '/tmp', repository: 'vowen-org/workspace' },
    {
      currentRepository: () => 'vowen-org/other',
      readRemote: async (_member, file) => {
        if (file === 'package.json') {
          return { status: 'found', text: JSON.stringify({ private: true }) }
        }
        return {
          status: 'found',
          text: JSON.stringify({
            release: { publishedPackages: ['@a/core', '@b/core'] },
          }),
        }
      },
    },
  )
  assert.deepEqual(workspaceContext, {
    packageName: '@a/core',
    taskName: 'Core publish',
  })
})

test('resolveNpmDispatchPublishContext rejects invalid remote manifests and ambiguous or unreadable workspaces', async () => {
  const cases: Array<{
    files: Record<
      string,
      { status: 'absent' | 'error' | 'found'; text?: string }
    >
    expected: RegExp
  }> = [
    {
      files: { 'package.json': { status: 'absent' } },
      expected: /Publish context cannot be resolved.*package\.json/,
    },
    {
      files: { 'package.json': { status: 'found', text: 'null' } },
      expected: /Publish package is invalid/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ name: 'bad name' }),
        },
      },
      expected: /Publish package is invalid/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ publishConfig: { directory: '../escape' } }),
        },
      },
      expected: /Publish context cannot be resolved.*package\.json/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ publishConfig: { directory: '' } }),
        },
      },
      expected: /Publish context cannot be resolved.*package\.json/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ publishConfig: { directory: '/abs' } }),
        },
      },
      expected: /Publish context cannot be resolved.*package\.json/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ publishConfig: { directory: 'bad space' } }),
        },
      },
      expected: /Publish context cannot be resolved.*package\.json/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ publishConfig: { directory: 'dist' } }),
        },
        'dist/package.json': {
          status: 'found',
          text: JSON.stringify({ private: true }),
        },
      },
      expected: /Publish context cannot be resolved.*dist\/package\.json/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ private: true }),
        },
        '.config/repo/vowen.json': { status: 'error', text: undefined },
      },
      expected: /Publish context cannot be read/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ private: true }),
        },
        '.config/repo/vowen.json': {
          status: 'found',
          text: JSON.stringify({
            release: { publishedPackages: ['pkg-a', 'pkg-b'] },
          }),
        },
      },
      expected: /Publish context is ambiguous/,
    },
    {
      files: {
        'package.json': {
          status: 'found',
          text: JSON.stringify({ private: true }),
        },
        '.config/repo/vowen.json': {
          status: 'found',
          text: JSON.stringify({ release: { publishedPackages: [] } }),
        },
      },
      expected: /Publish context cannot be resolved/,
    },
  ]

  for (const entry of cases) {
    await assert.rejects(
      resolveNpmDispatchPublishContext(
        { cwd: '/tmp', repository: 'vowen-org/bad' },
        {
          currentRepository: () => 'vowen-org/other',
          readRemote: async (_member, file) =>
            entry.files[file] ?? { status: 'absent' },
        },
      ),
      entry.expected,
    )
  }
})

test('main validates --name and --package against the resolved workspace layout', async t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
    mockState.layoutOverride = undefined
  })

  mockState.layoutOverride = {
    kind: 'multi',
    main: undefined,
    packages: [
      {
        dir: '/repo/packages/core',
        generatorPath: undefined,
        manifest: { name: '@vowen/core', version: '1.0.0' },
        manifestPath: '/repo/packages/core/package.json',
        name: '@vowen/core',
        platform: false,
        platformOwner: undefined,
        relDir: 'packages/core',
        relManifestPath: 'packages/core/package.json',
        version: '1.0.0',
      },
      {
        dir: '/repo/packages/adapter',
        generatorPath: undefined,
        manifest: { name: '@vowen/adapter', version: '1.0.0' },
        manifestPath: '/repo/packages/adapter/package.json',
        name: '@vowen/adapter',
        platform: false,
        platformOwner: undefined,
        relDir: 'packages/adapter',
        relManifestPath: 'packages/adapter/package.json',
        version: '1.0.0',
      },
    ],
    repository: undefined,
    rootPath: '/repo',
    subject: undefined,
    versionSource: {
      name: '@vowen/core',
      relManifestPath: 'packages/core/package.json',
      version: '1.0.0',
    },
  }

  process.argv = ['node', 'script.mts', '--name', 'Core publish']
  await assert.doesNotReject(() => main())

  process.argv = [
    'node',
    'script.mts',
    '--name',
    'Adapter publish',
    '--package',
    '@vowen/adapter',
  ]
  await assert.doesNotReject(() => main())

  process.argv = [
    'node',
    'script.mts',
    '--name',
    'Core publish',
    '--package',
    '@vowen/core',
  ]
  await assert.doesNotReject(() => main())

  process.argv = [
    'node',
    'script.mts',
    '--name',
    'Unknown publish',
    '--package',
    '@vowen/unknown',
  ]
  await assert.rejects(
    () => main(),
    /Publish package is outside this repository/,
  )

  process.argv = ['node', 'script.mts']
  await assert.rejects(() => main(), /Saw no name; wanted Core publish/)
})

test('CLI entrypoint responds to --describe --json and --help without mutating repo', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dispatch-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../../.vowen/scripts/registry/npm/publish-dispatch-context.mts',
  )

  const describeRun = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'publish-dispatch-context.mts')
  assert.match(manifest.description, /publish workflow display name/)

  const helpRun = spawnSync(process.execPath, [scriptPath, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /publish-dispatch-context\.mts --name/)
})
