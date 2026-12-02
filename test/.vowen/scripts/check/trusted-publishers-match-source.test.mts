import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { loadVowenConfig as realLoadVowenConfig } from '../../../../.vowen/scripts/paths.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  isMain: boolean
  loadRosterImpl: (repoRoot: string) => unknown
  loadVowenConfigImpl: (repoRoot: string) => unknown
  logs: string[]
  publishesToImpl: (
    roster: unknown,
    repoName: string,
    target: string,
  ) => boolean
  repoRoot: string
  resolveRepoNameImpl: (repoRoot: string) => string | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  runNpmWebAuthImpl: (config: {
    argv: string[]
    env: NodeJS.ProcessEnv
    isTty: boolean
    output: (chunk: Buffer | string) => void
    platform: NodeJS.Platform
  }) => Promise<number>
  spawnImpl: (
    cmd: string,
    args: readonly string[],
    opts: unknown,
  ) => Promise<{ stdout?: string | undefined }>
  warns: string[]
  writes: string[]
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-trusted-publishers-test-'),
)

const MOCK_KEY = Symbol.for('vowen.test.trustedPublishersMatchSource')

const state: MockState = {
  debugCalls: [],
  fails: [],
  isMain: true,
  loadRosterImpl: () => undefined,
  loadVowenConfigImpl: root => realLoadVowenConfig(root),
  logs: [],
  publishesToImpl: () => false,
  repoRoot: tempRoot,
  resolveRepoNameImpl: () => undefined,
  runMainCalls: [],
  runNpmWebAuthImpl: async () => 0,
  spawnImpl: async () => ({ stdout: '' }),
  warns: [],
  writes: [],
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const HOOKS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../packages/ai/catalog/hooks/vowen',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/trusted-publishers-match-source.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const ROSTER_URL = pathToFileURL(
  path.join(HOOKS_DIR, '_shared/vowen-roster.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const NPM_AUTH_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'npm/auth/run.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href

const MOCK_QUERY = '?trusted-publishers-mock=1'
const MOCKED_URLS = new Set([
  DEBUG_URL,
  SCRIPT_OUTPUT_URL,
  ROSTER_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
  NPM_AUTH_RUN_URL,
  PATHS_URL,
  CHILD_PROCESS_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          const logger = {
            error: (...args) => {},
            fail: (...args) => s.fails.push(args.map(String).join(' ')),
            info: () => {},
            log: (...args) => s.logs.push(args.map(String).join(' ')),
            warn: (...args) => s.warns.push(args.map(String).join(' ')),
            write: chunk => {
              s.writes.push(String(chunk))
              return true
            },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${ROSTER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function loadRosterFromRepo(repoRoot) {
            return s.loadRosterImpl(repoRoot)
          }
          export function resolveRepoName(repoRoot) {
            return s.resolveRepoNameImpl(repoRoot)
          }
          export function publishesTo(roster, repoName, target) {
            return s.publishesToImpl(roster, repoName, target)
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === `${NPM_AUTH_RUN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function runNpmWebAuth(config) {
            return s.runNpmWebAuthImpl(config)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export const REPO_ROOT = s.repoRoot
          export function loadVowenConfig(repoRoot) {
            return s.loadVowenConfigImpl(repoRoot)
          }
        `,
      }
    }
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.trustedPublishersMatchSource')]
          export function spawn(cmd, args, opts) {
            return s.spawnImpl(cmd, args, opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/trusted-publishers-match-source.mts')

after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetTempRepo(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
}

function makeBindingJson(
  overrides: {
    environment?: string
    file?: string
    id?: string
    repository?: string
  } = {},
): string {
  return JSON.stringify([
    {
      claims: {
        environment: overrides.environment ?? mod.EXPECTED_ENVIRONMENT,
        repository: overrides.repository ?? 'example-org/pkg',
        workflow_ref: {
          file: overrides.file ?? mod.EXPECTED_WORKFLOW_FILE,
        },
      },
      id: overrides.id ?? 'binding-1',
      permissions: ['createStagedPackage', 'manageDistTags'],
      type: 'github',
    },
  ])
}

describe('trusted-publishers-match-source', () => {
  beforeEach(() => {
    state.debugCalls.length = 0
    state.fails.length = 0
    state.logs.length = 0
    state.warns.length = 0
    state.writes.length = 0
    state.loadRosterImpl = () => undefined
    state.loadVowenConfigImpl = root => realLoadVowenConfig(root)
    state.publishesToImpl = () => false
    state.resolveRepoNameImpl = () => undefined
    state.runNpmWebAuthImpl = async () => 0
    state.spawnImpl = async () => ({ stdout: '' })
    resetTempRepo()
  })

  it('registers entrypoint via runMain when imported as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    state.loadRosterImpl = () => ({ repos: [] })
    state.resolveRepoNameImpl = () => 'crate-only'
    state.publishesToImpl = () => false

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    try {
      process.argv = ['node', 'script.mts']
      process.exitCode = undefined
      await state.runMainCalls[0]!.fn()
      assert.equal(process.exitCode, undefined)
      assert.match(state.logs[0]!, /SKIPPED — this repo publishes nothing/)
    } finally {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    }
  })

  it('parses GitHub repository slugs and strips PTY decoration', () => {
    assert.equal(mod.parseRepositorySlug(undefined), undefined)
    assert.equal(mod.parseRepositorySlug(''), undefined)
    assert.equal(
      mod.parseRepositorySlug('https://gitlab.com/org/repo'),
      undefined,
    )
    assert.equal(
      mod.parseRepositorySlug('git+https://github.com/example-org/vowen.git'),
      'example-org/vowen',
    )
    assert.equal(
      mod.parseRepositorySlug('git@github.com:example-org/vowen.git#main'),
      'example-org/vowen',
    )
    assert.equal(
      mod.parseRepositorySlug('https://github.com/example-org/vowen?ref=1'),
      'example-org/vowen',
    )

    assert.equal(
      mod.stripPtyDecoration('\u001B[32m\u280Brepository: a/b\r\u001B[0m\n'),
      'repository: a/b\n',
    )
  })

  it('parses trust lists from JSON, fallback key-value text, and empty output', () => {
    const fromJson = mod.parseTrustList(makeBindingJson())
    assert.equal(fromJson.repository, 'example-org/pkg')
    assert.equal(fromJson.file, mod.EXPECTED_WORKFLOW_FILE)
    assert.equal(fromJson.environment, mod.EXPECTED_ENVIRONMENT)

    const empty = mod.parseTrustList('')
    assert.deepEqual(empty, {
      environment: undefined,
      file: undefined,
      id: undefined,
      repository: undefined,
    })

    // Empty JSON array after key: value lines exercises the fallback parser.
    const fallbackOutput = [
      'ignored header',
      'repository: example-org/fallback',
      'file: publish-npm.yml',
      'environment: npm-publish',
      'id: id-9',
      '[]',
    ].join('\n')
    const fallback = mod.parseTrustLists(fallbackOutput)
    assert.equal(fallback.length, 1)
    assert.equal(fallback[0]!.repository, 'example-org/fallback')
    assert.equal(fallback[0]!.file, 'publish-npm.yml')
    assert.equal(fallback[0]!.environment, 'npm-publish')
    assert.equal(fallback[0]!.id, 'id-9')
  })

  it('detects binding drift, duplicate canonical bindings, and stale workflows', () => {
    assert.deepEqual(
      mod.findBindingDrift(
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: mod.EXPECTED_WORKFLOW_FILE,
          id: '1',
          repository: 'example-org/pkg',
        },
        'example-org/pkg',
      ),
      [],
    )

    const allDrifted = mod.findBindingDrift(
      {
        environment: 'wrong-env',
        file: 'wrong.yml',
        id: '1',
        repository: 'example-org/other',
      },
      'example-org/pkg',
    )
    assert.deepEqual(
      allDrifted.map(d => d.field),
      ['repository', 'file', 'environment'],
    )

    assert.deepEqual(
      mod.findBindingCollectionDrift([], 'example-org/pkg').map(d => d.field),
      ['repository', 'file', 'environment'],
    )

    const duplicateAndStale = mod.findBindingCollectionDrift(
      [
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: mod.EXPECTED_WORKFLOW_FILE,
          id: '1',
          repository: 'example-org/pkg',
        },
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: mod.EXPECTED_WORKFLOW_FILE,
          id: '2',
          repository: 'example-org/pkg',
        },
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: 'npm-publish.yml',
          id: '3',
          repository: 'example-org/pkg',
        },
      ],
      'example-org/pkg',
    )
    assert.ok(duplicateAndStale.some(d => d.field === 'bindings'))
    assert.ok(
      duplicateAndStale.some(
        d => d.field === 'file' && d.expected === 'removed',
      ),
    )

    // Falls back to repository-matching binding when none is canonical, then first binding.
    const repoMatchFallback = mod.findBindingCollectionDrift(
      [
        {
          environment: 'other',
          file: mod.EXPECTED_WORKFLOW_FILE,
          id: '1',
          repository: 'example-org/other',
        },
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: 'other.yml',
          id: '2',
          repository: 'example-org/pkg',
        },
      ],
      'example-org/pkg',
    )
    assert.deepEqual(repoMatchFallback, [
      {
        actual: 'other.yml',
        expected: mod.EXPECTED_WORKFLOW_FILE,
        field: 'file',
      },
    ])

    const firstFallback = mod.findBindingCollectionDrift(
      [
        {
          environment: mod.EXPECTED_ENVIRONMENT,
          file: mod.EXPECTED_WORKFLOW_FILE,
          id: '1',
          repository: 'example-org/other',
        },
      ],
      'example-org/pkg',
    )
    assert.deepEqual(firstFallback, [
      {
        actual: 'example-org/other',
        expected: 'example-org/pkg',
        field: 'repository',
      },
    ])
  })

  it('detects unauthenticated output and formats drift reports', () => {
    assert.equal(mod.isUnauthenticated('npm error code E401'), true)
    assert.equal(mod.isUnauthenticated('npm error code EOTP'), true)
    assert.equal(mod.isUnauthenticated('Unauthorized'), true)
    assert.equal(mod.isUnauthenticated('repository: example-org/pkg'), false)

    const formatted = mod.formatDrift('@scope/pkg', [
      { actual: undefined, expected: 'example-org/pkg', field: 'repository' },
      { actual: 'bad.yml', expected: 'publish-npm.yml', field: 'file' },
    ])
    assert.match(formatted, /repository is \(unset\); wanted example-org\/pkg/)
    assert.match(formatted, /file is bad\.yml; wanted publish-npm\.yml/)
    assert.match(formatted, /pnpm run npm:trust @scope\/pkg/)
  })

  it('reads trust list via runNpmWebAuth and resolves expected repository via spawn', async () => {
    state.runNpmWebAuthImpl = async config => {
      assert.deepEqual(config.argv, ['trust', 'list', '@scope/pkg'])
      config.output(Buffer.from('chunk-1 '))
      config.output(Buffer.from('chunk-2'))
      return 0
    }
    const output = await mod.readTrustList('@scope/pkg')
    assert.equal(output, 'chunk-1 chunk-2')
    assert.deepEqual(state.writes, ['chunk-1 ', 'chunk-2'])

    state.spawnImpl = async () => ({
      stdout: 'git+https://github.com/example-org/pkg.git\n',
    })
    assert.equal(
      await mod.expectedRepositoryFor('@scope/pkg'),
      'example-org/pkg',
    )

    state.spawnImpl = async () => ({ stdout: undefined })
    assert.equal(await mod.expectedRepositoryFor('@scope/pkg'), undefined)

    state.spawnImpl = async () => {
      throw new Error('npm failed')
    }
    assert.equal(await mod.expectedRepositoryFor('@scope/pkg'), undefined)
  })

  it('reads published names from vowen config, package.json, and roster channel', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tpm-helpers-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(mod.publishedNamesFromConfig(dir), [])
    assert.equal(mod.publishedNameFromManifest(dir), undefined)

    mkdirSync(path.join(dir, '.config/repo'), { recursive: true })
    writeFileSync(
      path.join(dir, '.config/repo/vowen.json'),
      JSON.stringify({ release: null }),
    )
    assert.deepEqual(mod.publishedNamesFromConfig(dir), [])

    writeFileSync(
      path.join(dir, '.config/repo/vowen.json'),
      JSON.stringify({ release: { publishedPackages: 'bad' } }),
    )
    assert.deepEqual(mod.publishedNamesFromConfig(dir), [])

    writeFileSync(
      path.join(dir, '.config/repo/vowen.json'),
      JSON.stringify({
        release: { publishedPackages: ['@scope/a', '', 123, '@scope/b'] },
      }),
    )
    assert.deepEqual(mod.publishedNamesFromConfig(dir), [
      '@scope/a',
      '@scope/b',
    ])

    writeFileSync(path.join(dir, 'package.json'), '{bad json')
    assert.equal(mod.publishedNameFromManifest(dir), undefined)

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@scope/priv', private: true }),
    )
    assert.equal(mod.publishedNameFromManifest(dir), undefined)

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@scope/pub' }),
    )
    assert.equal(mod.publishedNameFromManifest(dir), '@scope/pub')

    state.loadRosterImpl = () => undefined
    assert.equal(mod.repoHasNoNpmChannel(dir), false)

    state.loadRosterImpl = () => ({ repos: [] })
    state.resolveRepoNameImpl = () => undefined
    assert.equal(mod.repoHasNoNpmChannel(dir), false)

    state.resolveRepoNameImpl = () => 'repo-a'
    state.publishesToImpl = () => false
    assert.equal(mod.repoHasNoNpmChannel(dir), true)

    state.publishesToImpl = () => true
    assert.equal(mod.repoHasNoNpmChannel(dir), false)
  })

  it('main handles missing package names, config/manifest discovery, skip/drift/clean paths', async () => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    try {
      // 1. No args, publishes to npm, neither config nor manifest has package name.
      state.loadRosterImpl = () => ({ repos: [] })
      state.resolveRepoNameImpl = () => 'js-repo'
      state.publishesToImpl = () => true
      process.argv = ['node', 'script.mts', '--json']
      process.exitCode = undefined
      await mod.default()
      assert.equal(process.exitCode, 1)
      assert.match(state.fails[0]!, /no packages: this repo publishes to npm/)

      // 2. Discovers name from release.publishedPackages and passes cleanly.
      state.fails.length = 0
      mkdirSync(path.join(tempRoot, '.config/repo'), { recursive: true })
      writeFileSync(
        path.join(tempRoot, '.config/repo/vowen.json'),
        JSON.stringify({ release: { publishedPackages: ['@scope/from-cfg'] } }),
      )
      state.spawnImpl = async () => ({
        stdout: 'https://github.com/example-org/pkg',
      })
      state.runNpmWebAuthImpl = async config => {
        config.output(Buffer.from(makeBindingJson()))
        return 0
      }
      process.exitCode = undefined
      await mod.default()
      assert.equal(process.exitCode, undefined)
      assert.equal(state.debugCalls.length, 1)

      // 3. Discovers name from package.json when config has none, handles skipped branches.
      resetTempRepo()
      writeFileSync(
        path.join(tempRoot, 'package.json'),
        JSON.stringify({ name: '@scope/from-pkg' }),
      )
      state.spawnImpl = async () => ({ stdout: '' })
      process.exitCode = undefined
      await mod.default()
      assert.equal(process.exitCode, undefined)
      assert.match(state.warns[0]!, /skipped — the packument carries no GitHub/)
      assert.match(state.warns[1]!, /1 package\(s\) unread/)

      // 4. Explicit CLI package args covering unauth, empty binding, and drift.
      state.warns.length = 0
      state.fails.length = 0
      process.argv = [
        'node',
        'script.mts',
        '@scope/unauth',
        '@scope/empty',
        '@scope/drifted',
      ]
      state.spawnImpl = async () => ({
        stdout: 'https://github.com/example-org/pkg',
      })
      state.runNpmWebAuthImpl = async config => {
        const pkg = config.argv[2]
        if (pkg === '@scope/unauth') {
          config.output(Buffer.from('E401 Unauthorized'))
        } else if (pkg === '@scope/empty') {
          config.output(Buffer.from(''))
        } else {
          config.output(
            Buffer.from(
              makeBindingJson({ repository: 'example-org/wrong-repo' }),
            ),
          )
        }
        return 0
      }
      process.exitCode = undefined
      await mod.default()
      assert.equal(process.exitCode, 1)
      assert.match(state.warns[0]!, /skipped — no npm session/)
      assert.match(state.warns[1]!, /skipped — no binding reported/)
      assert.match(
        state.fails[0]!,
        /@scope\/drifted: the trusted-publisher binding does not match/,
      )
    } finally {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    }
  })
})
