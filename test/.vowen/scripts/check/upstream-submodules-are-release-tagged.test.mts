import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface ReleaseTaggedMockState {
  failMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.upstream-submodules-are-release-tagged.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/upstream-submodules-are-release-tagged.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-release-tagged-init-'),
)
const mockState: ReleaseTaggedMockState = {
  failMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-tagged-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-release-tagged.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:release-tagged-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-release-tagged.test.mocks')]
          export function getScriptLogger() {
            return {
              fail: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:release-tagged-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:release-tagged-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.upstream-submodules-are-release-tagged.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:release-tagged-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:release-tagged-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:release-tagged-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:release-tagged-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findViolations, looksLikeReleaseTag, parseUpstreamPins, runCheck } =
  await import('../../../../.vowen/scripts/check/upstream-submodules-are-release-tagged.mts')

afterEach(() => {
  mockState.failMessages.length = 0
  mockState.repoRoot = initialRepo
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('upstream-submodules-are-release-tagged', () => {
  it('registers entrypoint with runMain and invokes runCheck', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
  })

  it('looksLikeReleaseTag accepts version and build tags and rejects moving branches', () => {
    assert.equal(looksLikeReleaseTag('v0.4.5'), true)
    assert.equal(looksLikeReleaseTag('curl-8_19_0'), true)
    assert.equal(looksLikeReleaseTag('REL_17_9'), true)
    assert.equal(looksLikeReleaseTag('b10488'), true)

    assert.equal(looksLikeReleaseTag(undefined), false)
    assert.equal(looksLikeReleaseTag(''), false)
    assert.equal(looksLikeReleaseTag('main'), false)
    assert.equal(looksLikeReleaseTag('v6'), false)
    assert.equal(looksLikeReleaseTag('b123'), false)
    assert.equal(looksLikeReleaseTag('bugfix/b1234'), false)
  })

  it('parseUpstreamPins parses upstream blocks, annotations, and ignores non-upstream/stray lines', () => {
    const gitmodules = [
      '# no-release-tag: dangling annotation before stray text',
      'stray-top-level-line',
      '',
      '# regular comment',
      '[other-section "ignored"]',
      '# no-release-tag: upstream publishes no tags',
      '[submodule "upstream/no-rel"]',
      '  path = upstream/no-rel',
      '  branch = main',
      '  url = https://example.com/no-rel.git',
      '  malformed-line-without-equals',
      '',
      '[submodule "upstream/empty-path"]',
      '  path =',
      '  branch = v1.2.3',
      '',
      '[submodule "vendor/not-upstream"]',
      '  path = vendor/not-upstream',
      '  branch = main',
      '',
      '[submodule "nested"]',
      '  path = packages/a/upstream/b',
      '  branch = main',
    ].join('\r\n')

    assert.deepEqual(parseUpstreamPins(gitmodules), [
      {
        name: 'upstream/no-rel',
        path: 'upstream/no-rel',
        branch: 'main',
        noReleaseTag: true,
      },
      {
        name: 'upstream/empty-path',
        path: '',
        branch: 'v1.2.3',
        noReleaseTag: false,
      },
      {
        name: 'nested',
        path: 'packages/a/upstream/b',
        branch: 'main',
        noReleaseTag: false,
      },
    ])
  })

  it('findViolations filters annotated and release-tagged pins', () => {
    const violations = findViolations([
      {
        name: 'a',
        path: 'upstream/a',
        branch: 'v1.0.0',
        noReleaseTag: false,
      },
      {
        name: 'b',
        path: 'upstream/b',
        branch: 'main',
        noReleaseTag: true,
      },
      {
        name: 'c',
        path: 'upstream/c',
        branch: 'main',
        noReleaseTag: false,
      },
      {
        name: 'd',
        path: 'upstream/d',
        branch: undefined,
        noReleaseTag: false,
      },
    ])
    assert.deepEqual(
      violations.map(v => v.name),
      ['c', 'd'],
    )
  })

  it('runCheck returns 0 when .gitmodules is missing, has no upstream pins, or all are compliant', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-tag-pass-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(runCheck(dir), 0)

    const gitmodulesPath = path.join(dir, '.gitmodules')
    writeFileSync(
      gitmodulesPath,
      '[submodule "vendor/x"]\n  path = vendor/x\n  branch = main\n',
      'utf8',
    )
    assert.equal(runCheck(dir), 0)

    writeFileSync(
      gitmodulesPath,
      '[submodule "upstream/x"]\n  path = upstream/x\n  branch = v2.0.1\n',
      'utf8',
    )
    assert.equal(runCheck(dir), 0)
    assert.equal(mockState.failMessages.length, 0)
  })

  it('runCheck logs violations and returns 1 when upstream pins a moving or unset branch', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-tag-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, '.gitmodules'),
      [
        '[submodule "upstream/moving"]',
        '  path = upstream/moving',
        '  branch = main',
        '[submodule "upstream/unset"]',
        '  path = upstream/unset',
      ].join('\n'),
      'utf8',
    )

    assert.equal(runCheck(dir), 1)
    assert.equal(mockState.failMessages.length, 1)
    assert.match(mockState.failMessages[0]!, /upstream\/moving: branch = main/)
    assert.match(
      mockState.failMessages[0]!,
      /upstream\/unset: branch = \(unset\)/,
    )
  })
})
