import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { COMMAND_GROUP_METADATA_PATH } from '../../../../.vowen/scripts/commands/types.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface CheckNamesMockState {
  debugs: Array<[string, string]>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.checkNames')
const state: CheckNamesMockState = {
  debugs: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/check-names.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:check-names-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:check-names-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:check-names-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:check-names-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:check-names-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:check-names-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkNames')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:check-names-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkNames')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: msg => s.fails.push(msg),
              warn: msg => s.fails.push(msg),
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:check-names-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkNames')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:check-names-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.checkNames')].isMain
          }
        `,
      }
    }
    if (url === 'mock:check-names-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkNames')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  commandOperationWrapperPaths,
  hasMatchingCheckDocument,
  isAssertionName,
  listCheckDirs,
  main,
  scanCheckNames,
} = await import('../../../../.vowen/scripts/check/check-names.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-check-names-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('check-names', () => {
  const originalExitCode = process.exitCode
  const originalArgv = [...process.argv]

  afterEach(() => {
    state.debugs = []
    state.fails = []
    process.exitCode = originalExitCode
    process.argv = [...originalArgv]
  })

  it('recognizes assertion check basenames across verb families and parity', () => {
    assert.equal(isAssertionName('paths-are-canonical'), true)
    assert.equal(isAssertionName('entry-is-fail-soft'), true)
    assert.equal(isAssertionName('agents-have-citations'), true)
    assert.equal(isAssertionName('package-has-exports'), true)
    assert.equal(isAssertionName('headers-match'), true)
    assert.equal(isAssertionName('tails-match-naming-domain'), true)
    assert.equal(isAssertionName('citations-resolve'), true)
    assert.equal(isAssertionName('vowen-soak-exclude-parity'), true)

    assert.equal(isAssertionName('paths-are'), false)
    assert.equal(isAssertionName('check-is'), false)
    assert.equal(isAssertionName('are-canonical'), false)
    assert.equal(isAssertionName('naming-domain'), false)
  })

  it('resolves matching topic documents in live, universal, and conditional roots', t => {
    const root = makeTempDir(t)

    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'scripts/vowen/check', tier: 'vowen' },
        'Invalid_Name',
      ),
      false,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'scripts/vowen/check', tier: 'vowen' },
        'bad-',
      ),
      false,
    )

    writeFile(path.join(root, 'docs/vowen/agents.md/code-is-law.md'), '# doc\n')
    mkdirSync(path.join(root, 'docs/vowen/agents.md/dir-not-file.md'), {
      recursive: true,
    })

    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'scripts/vowen/check', tier: 'vowen' },
        'code-is-law',
      ),
      true,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'scripts/vowen/check', tier: 'vowen' },
        'missing-doc',
      ),
      false,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'scripts/vowen/check', tier: 'vowen' },
        'dir-not-file',
      ),
      false,
    )

    writeFile(
      path.join(
        root,
        'template/base/universal/docs/repo/agents.md/universal-topic.md',
      ),
      '# universal\n',
    )
    writeFile(
      path.join(
        root,
        'template/base/conditional/rust/docs/repo/agents.md/rust-topic.md',
      ),
      '# rust\n',
    )

    assert.equal(
      hasMatchingCheckDocument(
        root,
        { dir: 'template/base/universal/scripts/repo/check', tier: 'repo' },
        'universal-topic',
      ),
      true,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        {
          dir: 'template/base/conditional/rust/scripts/repo/check',
          tier: 'repo',
        },
        'rust-topic',
      ),
      true,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        {
          dir: 'template/base/conditional/rust/scripts/repo/check',
          tier: 'repo',
        },
        'universal-topic',
      ),
      true,
    )
    assert.equal(
      hasMatchingCheckDocument(
        root,
        {
          dir: 'template/base/conditional/rust/scripts/repo/check',
          tier: 'repo',
        },
        'absent-topic',
      ),
      false,
    )
  })

  it('enumerates check dirs for member repos and template-source repos', t => {
    const memberRoot = makeTempDir(t)
    assert.deepEqual(
      {
        ...listCheckDirs(memberRoot),
        dirs: listCheckDirs(memberRoot).dirs.map(d => ({ ...d })),
      },
      {
        dirs: [
          { dir: path.join('scripts', 'vowen', 'check'), tier: 'vowen' },
          { dir: path.join('scripts', 'repo', 'check'), tier: 'repo' },
        ],
        templateSource: false,
      },
    )

    const templateNoCond = makeTempDir(t)
    mkdirSync(path.join(templateNoCond, 'template/base/universal'), {
      recursive: true,
    })
    assert.deepEqual(
      {
        ...listCheckDirs(templateNoCond),
        dirs: listCheckDirs(templateNoCond).dirs.map(d => ({ ...d })),
      },
      {
        dirs: [
          { dir: path.join('scripts', 'vowen', 'check'), tier: 'vowen' },
          { dir: path.join('scripts', 'repo', 'check'), tier: 'repo' },
        ],
        templateSource: true,
      },
    )

    const templateWithCond = makeTempDir(t)
    mkdirSync(
      path.join(
        templateWithCond,
        'template/base/universal/scripts/vowen/check',
      ),
      { recursive: true },
    )
    mkdirSync(
      path.join(
        templateWithCond,
        'template/base/conditional/rust/scripts/repo/check',
      ),
      { recursive: true },
    )
    writeFile(
      path.join(templateWithCond, 'template/base/conditional/not-a-dir.txt'),
      'ignore',
    )
    assert.deepEqual(
      {
        ...listCheckDirs(templateWithCond),
        dirs: listCheckDirs(templateWithCond).dirs.map(d => ({ ...d })),
      },
      {
        dirs: [
          {
            dir: path.join(
              'template',
              'base',
              'universal',
              'scripts',
              'vowen',
              'check',
            ),
            tier: 'vowen',
          },
          {
            dir: path.join(
              'template',
              'base',
              'conditional',
              'rust',
              'scripts',
              'repo',
              'check',
            ),
            tier: 'repo',
          },
          { dir: path.join('scripts', 'vowen', 'check'), tier: 'vowen' },
          { dir: path.join('scripts', 'repo', 'check'), tier: 'repo' },
        ],
        templateSource: true,
      },
    )
  })

  it('extracts command operation wrapper script targets when metadata exists', t => {
    const emptyRoot = makeTempDir(t)
    assert.deepEqual([...commandOperationWrapperPaths(emptyRoot)], [])

    const root = makeTempDir(t)
    writeFile(
      path.join(root, COMMAND_GROUP_METADATA_PATH),
      JSON.stringify({
        groups: {
          check: {
            commands: {
              check: 'check',
              fix: 'check:fix',
              test: 'check:test',
              update: 'check:update',
            },
            externalTools: [],
            packages: [],
            sources: [],
          },
        },
        scripts: {
          check: { body: 'node .vowen/scripts/check.mts' },
          'check:fix': { body: 'node scripts/vowen/check/fix-wrapper.mts' },
          'check:test': {},
          'check:update': {
            body: 'node template/base/universal/scripts/vowen/check/update-wrapper.mts',
          },
        },
      }),
    )

    const wrappers = commandOperationWrapperPaths(root)
    assert.equal(wrappers.has('scripts/vowen/check/fix-wrapper.mts'), true)
    assert.equal(
      wrappers.has(
        'template/base/universal/scripts/vowen/check/update-wrapper.mts',
      ),
      true,
    )
    assert.equal(wrappers.size, 2)
  })

  it('scans check names, skips wrappers/runner/duplicates, and reports violations', t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, COMMAND_GROUP_METADATA_PATH),
      JSON.stringify({
        groups: {
          check: {
            commands: {
              check: 'check',
              fix: 'check:fix',
              test: 'check:test',
              update: 'check:update',
            },
            externalTools: [],
            packages: [],
            sources: [],
          },
        },
        scripts: {
          check: { body: 'node .vowen/scripts/check.mts' },
          'check:fix': { body: 'node scripts/vowen/check/op-wrapper.mts' },
          'check:test': {},
          'check:update': {
            body: 'node template/base/universal/scripts/vowen/check/tpl-wrapper.mts',
          },
        },
      }),
    )

    const tplVowenCheckDir = path.join(
      root,
      'template/base/universal/scripts/vowen/check',
    )
    const liveVowenCheckDir = path.join(root, 'scripts/vowen/check')

    // Valid & skipped files in template
    writeFile(path.join(tplVowenCheckDir, 'check.mts'))
    writeFile(path.join(tplVowenCheckDir, 'op-wrapper.mts'))
    writeFile(path.join(tplVowenCheckDir, 'tpl-wrapper.mts'))
    writeFile(path.join(tplVowenCheckDir, 'paths-are-valid.mts'))
    writeFile(path.join(tplVowenCheckDir, 'shared-topic.mts'))
    writeFile(
      path.join(
        root,
        'template/base/universal/docs/vowen/agents.md/shared-topic.md',
      ),
    )
    writeFile(path.join(tplVowenCheckDir, 'README.md'))
    mkdirSync(path.join(tplVowenCheckDir, '_shared'), { recursive: true })

    // Invalid in template AND duplicated in live (should report only template)
    writeFile(path.join(tplVowenCheckDir, 'bad-dup-name.mts'))
    writeFile(path.join(liveVowenCheckDir, 'bad-dup-name.mts'))
    // Invalid only in live
    writeFile(path.join(liveVowenCheckDir, 'bad-live-only.mts'))
    // Live repo dir deliberately absent so readdirSync catch path is exercised

    const violations = scanCheckNames(root)
    assert.deepEqual(violations, [
      {
        name: 'bad-dup-name.mts',
        relPath: 'template/base/universal/scripts/vowen/check/bad-dup-name.mts',
        suggestion:
          'use an assertion name or match docs/vowen/agents.md/bad-dup-name.md with a lowercase topic name describing the same responsibility',
      },
      {
        name: 'bad-live-only.mts',
        relPath: 'scripts/vowen/check/bad-live-only.mts',
        suggestion:
          'use an assertion name or match docs/vowen/agents.md/bad-live-only.md with a lowercase topic name describing the same responsibility',
      },
    ])
  })

  it('handles clean, quiet, failing main() runs and entrypoint wiring', t => {
    const cleanRoot = makeTempDir(t)
    writeFile(
      path.join(cleanRoot, 'scripts/vowen/check/rules-are-valid.mts'),
      '',
    )
    state.setRepoRoot!(cleanRoot)

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    // Run via captured runMain callback (non-quiet)
    process.argv = ['node', 'check-names.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[check-names] check names use assertions or matching topic documents.',
      ],
    ])

    // Quiet run suppresses debugNs
    state.debugs = []
    process.argv = ['node', 'check-names.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
    assert.equal(process.exitCode, originalExitCode)

    // Failing run logs violations and sets exitCode = 1
    const badRoot = makeTempDir(t)
    writeFile(path.join(badRoot, 'scripts/repo/check/bad-topic.mts'), '')
    state.setRepoRoot!(badRoot)
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /scripts\/repo\/check\/bad-topic\.mts/)
  })
})
