import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import type { GhSpawn } from '../../../../.vowen/scripts/lint-github-settings/detect.mts'
import { REQUIRED_APP_SLUGS } from '../../../../.vowen/scripts/lint-github-settings/types.mts'

interface SpawnResult {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface DetectMockState {
  gitCalls: Array<{ args: readonly string[]; options: unknown }>
  gitResult: SpawnResult
  repoRoot: string
  setRepoRoot: (dir: string) => void
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: unknown
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => SpawnResult
}

const MOCK_KEY = Symbol.for('vowen.test.lintGithubSettingsDetectMocks')
const mockState: DetectMockState = {
  gitCalls: [],
  gitResult: { status: 0, stdout: '', stderr: '' },
  repoRoot: os.tmpdir(),
  setRepoRoot: () => {},
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:detect-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lintGithubSettingsDetectMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:detect-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lintGithubSettingsDetectMocks')]
          export function gitSync(args, options = {}) {
            state.gitCalls.push({ args, options })
            return state.gitResult
          }
        `,
      }
    }
    if (url === 'mock:detect-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lintGithubSettingsDetectMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            state.repoRoot = dir
            REPO_ROOT = dir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lint-github-settings/detect.mts',
      )
    ) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:detect-child-process' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:detect-git-exec' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:detect-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  detectInstalledApps,
  detectLocalShadows,
  ghApi,
  ghBodyFieldFlags,
  ghSpawn,
  loadCustomProperties,
  readDeclaredApps,
  resolveRepo,
} = await import('../../../../.vowen/scripts/lint-github-settings/detect.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.gitCalls.length = 0
  mockState.gitResult = { status: 0, stdout: '', stderr: '' }
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '', stderr: '' })
  mockState.setRepoRoot(os.tmpdir())
})

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-gh-detect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot(dir)
  return dir
}

describe('lint-github-settings/detect', () => {
  describe('resolveRepo', () => {
    it('parses SSH and HTTPS GitHub origin URLs with or without .git', () => {
      const cases: Array<[string, string]> = [
        ['git@github.com:example-org/vowen.git\n', 'example-org/vowen'],
        ['git@github.com:example-org/vowen', 'example-org/vowen'],
        ['https://github.com/example-org/vowen.git\n', 'example-org/vowen'],
        ['https://github.com/example-org/vowen', 'example-org/vowen'],
      ]
      for (const [stdout, expected] of cases) {
        mockState.gitResult = { status: 0, stdout }
        assert.equal(resolveRepo(), expected)
      }
      assert.deepEqual(mockState.gitCalls[0], {
        args: ['config', '--get', 'remote.origin.url'],
        options: { cwd: os.tmpdir() },
      })
    })

    it('returns undefined when git fails or remote is not GitHub', () => {
      mockState.gitResult = { status: 1, stdout: '' }
      assert.equal(resolveRepo(), undefined)

      mockState.gitResult = {
        status: 0,
        stdout: 'https://gitlab.com/example-org/vowen.git\n',
      }
      assert.equal(resolveRepo(), undefined)
    })
  })

  describe('ghSpawn', () => {
    it('forwards gh arguments and normalizes stdout/stderr', () => {
      mockState.spawnHandler = () => ({
        status: 0,
        stderr: 'warn',
        stdout: '{"ok":true}',
      })
      const res = ghSpawn(['api', 'user'])
      assert.deepEqual(res, {
        status: 0,
        stderr: 'warn',
        stdout: '{"ok":true}',
      })
      assert.deepEqual(mockState.spawnCalls, [
        {
          command: 'gh',
          args: ['api', 'user'],
          options: { cwd: os.tmpdir() },
        },
      ])

      mockState.spawnHandler = () => ({
        status: null,
        stderr: undefined,
        stdout: undefined,
      })
      assert.deepEqual(ghSpawn(['api', 'rate_limit']), {
        status: null,
        stderr: '',
        stdout: '',
      })
    })
  })

  describe('ghBodyFieldFlags', () => {
    it('uses -f for strings and -F for raw JSON values', () => {
      assert.deepEqual(ghBodyFieldFlags({}), [])
      assert.deepEqual(
        ghBodyFieldFlags({
          str: 'main',
          bool: true,
          num: 42,
          nil: null,
          arr: ['a', 'b'],
          obj: { nested: 1 },
        }),
        [
          '-f',
          'str=main',
          '-F',
          'bool=true',
          '-F',
          'num=42',
          '-F',
          'nil=null',
          '-F',
          'arr=["a","b"]',
          '-F',
          'obj={"nested":1}',
        ],
      )
    })
  })

  describe('ghApi', () => {
    it('supports default ghSpawn, PATCH method, body flags, empty stdout, and invalid JSON', () => {
      mockState.spawnHandler = () => ({
        status: 0,
        stdout: '{"default_branch":"main"}',
      })
      assert.deepEqual(ghApi('repos/org/repo'), { default_branch: 'main' })
      assert.deepEqual(mockState.spawnCalls[0]?.args, ['api', 'repos/org/repo'])

      const calls: string[][] = []
      const runGh: GhSpawn = args => {
        calls.push(args)
        return { status: 0, stdout: '   ' }
      }
      const empty = ghApi('repos/org/repo', {
        method: 'PATCH',
        body: { has_wiki: false, name: 'repo' },
        runGh,
      })
      assert.equal(empty, undefined)
      assert.deepEqual(calls, [
        [
          'api',
          'repos/org/repo',
          '-X',
          'PATCH',
          '-F',
          'has_wiki=false',
          '-f',
          'name=repo',
        ],
      ])

      assert.equal(
        ghApi('repos/org/repo', {
          runGh: () => ({ status: 0, stdout: '{invalid' }),
        }),
        undefined,
      )
    })

    it('returns undefined on non-zero exit and logs when DEBUG is set', t => {
      const stderrWrites: string[] = []
      t.mock.method(process.stderr, 'write', (chunk: unknown) => {
        stderrWrites.push(String(chunk))
        return true
      })

      const quiet = withEnvSync({ DEBUG: undefined }, () =>
        ghApi('repos/org/repo', {
          runGh: () => ({ status: 1, stdout: '', stderr: 'forbidden' }),
        }),
      )
      assert.equal(quiet, undefined)
      assert.deepEqual(stderrWrites, [])

      const debugWithStderr = withEnvSync({ DEBUG: '1' }, () =>
        ghApi('repos/org/repo', {
          runGh: () => ({ status: 1, stdout: '', stderr: 'not found' }),
        }),
      )
      assert.equal(debugWithStderr, undefined)

      const debugWithoutStderr = withEnvSync({ DEBUG: '1' }, () =>
        ghApi('repos/org/repo', {
          runGh: () => ({ status: 1, stdout: '' }),
        }),
      )
      assert.equal(debugWithoutStderr, undefined)
      assert.deepEqual(stderrWrites, [
        'gh api repos/org/repo failed: not found\n',
        'gh api repos/org/repo failed: \n',
      ])
    })
  })

  describe('loadCustomProperties', () => {
    it('normalizes valid custom property arrays and falls back to empty object', () => {
      mockState.spawnHandler = () => ({ status: 1, stdout: '' })
      assert.deepEqual(loadCustomProperties('org/repo'), {})

      assert.deepEqual(
        loadCustomProperties('org/repo', () => ({
          status: 0,
          stdout: JSON.stringify({ not: 'an-array' }),
        })),
        {},
      )

      const props = loadCustomProperties('org/repo', () => ({
        status: 0,
        stdout: JSON.stringify([
          { property_name: 'doesnt-touch-customers', value: 'true' },
          { property_name: 'cleared', value: null },
          { property_name: 123, value: 'skip' },
          { property_name: 'ignored-number', value: 42 },
          { property_name: 'ignored-array', value: ['a'] },
        ]),
      }))
      assert.deepEqual(props, {
        'doesnt-touch-customers': 'true',
        cleared: null,
      })
    })
  })

  describe('readDeclaredApps', () => {
    it('returns empty set when config is absent, unreadable, invalid JSON, or non-object', t => {
      const repoDir = makeTempRepo(t)
      assert.deepEqual([...readDeclaredApps()], [])

      const primaryPath = path.join(repoDir, '.config', 'repo', 'vowen.json')
      mkdirSync(primaryPath, { recursive: true })
      assert.deepEqual([...readDeclaredApps()], [])
      rmSync(primaryPath, { recursive: true, force: true })

      writeFileSync(primaryPath, '{bad json', 'utf8')
      assert.deepEqual([...readDeclaredApps()], [])

      writeFileSync(primaryPath, '["array"]', 'utf8')
      assert.deepEqual([...readDeclaredApps()], [])

      writeFileSync(primaryPath, 'null', 'utf8')
      assert.deepEqual([...readDeclaredApps()], [])

      writeFileSync(primaryPath, '{}', 'utf8')
      assert.deepEqual([...readDeclaredApps()], [])

      writeFileSync(primaryPath, JSON.stringify({ github: null }), 'utf8')
      assert.deepEqual([...readDeclaredApps()], [])

      writeFileSync(
        primaryPath,
        JSON.stringify({ github: { apps: 'not-array' } }),
        'utf8',
      )
      assert.deepEqual([...readDeclaredApps()], [])
    })

    it('reads string app entries from primary config and falls back to legacy .vowen.json', t => {
      const repoDir = makeTempRepo(t)
      writeFileSync(
        path.join(repoDir, '.vowen.json'),
        JSON.stringify({
          github: { apps: ['cursor', 42, 'vowen-trufflehog'] },
        }),
        'utf8',
      )
      assert.deepEqual([...readDeclaredApps()], ['cursor', 'vowen-trufflehog'])

      const primaryDir = path.join(repoDir, '.config', 'repo')
      mkdirSync(primaryDir, { recursive: true })
      writeFileSync(
        path.join(primaryDir, 'vowen.json'),
        JSON.stringify({ github: { apps: ['vowen-security'] } }),
        'utf8',
      )
      assert.deepEqual([...readDeclaredApps()], ['vowen-security'])
    })
  })

  describe('detectInstalledApps', () => {
    it('handles failed commits fetch, missing shas, missing suites, and early break', () => {
      mockState.spawnHandler = () => ({ status: 1, stdout: '' })
      assert.deepEqual([...detectInstalledApps('org/repo', 'main')], [])

      const queriedShas: string[] = []
      const runGh: GhSpawn = args => {
        const endpoint = args[1] ?? ''
        if (endpoint.includes('/commits?')) {
          return {
            status: 0,
            stdout: JSON.stringify([
              {},
              { sha: 'sha-empty-suites' },
              { sha: 'sha-partial' },
              { sha: 'sha-remaining' },
              { sha: 'sha-never-reached' },
            ]),
          }
        }
        queriedShas.push(endpoint)
        if (endpoint.includes('sha-empty-suites')) {
          return { status: 0, stdout: '{}' }
        }
        if (endpoint.includes('sha-partial')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              check_suites: [{}, { app: {} }, { app: { slug: 'cursor' } }],
            }),
          }
        }
        if (endpoint.includes('sha-remaining')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              check_suites: [
                { app: { slug: REQUIRED_APP_SLUGS[1] } },
                { app: { slug: REQUIRED_APP_SLUGS[2] } },
              ],
            }),
          }
        }
        return { status: 0, stdout: '{}' }
      }

      const seen = detectInstalledApps('org/repo', 'release/1.0', runGh)
      assert.deepEqual([...seen].toSorted(), [...REQUIRED_APP_SLUGS].toSorted())
      assert.equal(
        queriedShas.some(q => q.includes('sha-never-reached')),
        false,
      )

      const partial = detectInstalledApps('org/repo', 'main', args => {
        if (args[1]?.includes('/commits?')) {
          return { status: 0, stdout: JSON.stringify([{ sha: 'only-one' }]) }
        }
        return {
          status: 0,
          stdout: JSON.stringify({
            check_suites: [{ app: { slug: 'cursor' } }],
          }),
        }
      })
      assert.deepEqual([...partial], ['cursor'])
    })
  })

  describe('detectLocalShadows', () => {
    it('returns empty array when workflows API fails or returns no workflows', () => {
      mockState.spawnHandler = () => ({ status: 1, stdout: '' })
      assert.deepEqual(detectLocalShadows('org/repo'), [])

      assert.deepEqual(
        detectLocalShadows('org/repo', () => ({ status: 0, stdout: '{}' })),
        [],
      )
    })

    it('filters non-matching paths, exemptions, decode failures, and reports unexempted shadows', () => {
      const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
      const workflows = [
        {},
        { path: 'other/dir/lint.yml' },
        { path: '.github/workflows/_local-not-for-reuse-lint.yml' },
        { path: '.github/workflows/custom.yml' },
        { path: '.github/workflows/setup.yml' },
        { path: '.github/workflows/install.yml' },
        { path: '.github/workflows/build.yml' },
        { path: '.github/workflows/lint.yml' },
        { path: '.github/workflows/test.yml' },
        { path: '.github/workflows/release.yml' },
      ]

      const runGh: GhSpawn = args => {
        const endpoint = args[1] ?? ''
        if (endpoint.includes('/actions/workflows')) {
          return { status: 0, stdout: JSON.stringify({ workflows }) }
        }
        if (endpoint.endsWith('/setup.yml')) {
          return { status: 1, stdout: '' }
        }
        if (endpoint.endsWith('/install.yml')) {
          return { status: 0, stdout: '{invalid-json' }
        }
        if (endpoint.endsWith('/build.yml')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              encoding: 'utf8',
              content: 'name: Build',
            }),
          }
        }
        if (endpoint.endsWith('/lint.yml')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              encoding: 'base64',
              content: b64(
                'jobs:\n  lint:\n    uses: example-org/vowen-registry/.github/workflows/lint.yml@abc\n',
              ),
            }),
          }
        }
        if (endpoint.endsWith('/test.yml')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              encoding: 'base64',
              content: b64(
                '# socket-bypass: workflow-shadow -- custom matrix\nname: Test\n',
              ),
            }),
          }
        }
        if (endpoint.endsWith('/release.yml')) {
          return {
            status: 0,
            stdout: JSON.stringify({
              encoding: 'base64',
              content: b64('name: Local Release\non: push\n'),
            }),
          }
        }
        return { status: 1, stdout: '' }
      }

      assert.deepEqual(detectLocalShadows('org/repo', runGh), [
        {
          basename: 'release.yml',
          localPath: '.github/workflows/release.yml',
        },
      ])
    })
  })
})
