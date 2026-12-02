import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-guard-nudge-'))

const MOCK_KEY = Symbol.for('vowen.test.guardNudgeOverlap')
const mockState = {
  debugs: [] as Array<[string, string]>,
  fails: [] as string[],
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{ fn: () => Promise<void>; meta: ScriptMeta }>,
  warns: [] as string[],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/hooks-have-no-guard-nudge-overlap.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gn-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardNudgeOverlap')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              warn: msg => s.warns.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:gn-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardNudgeOverlap')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:gn-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.guardNudgeOverlap')].repoRoot
        `,
      }
    }
    if (url === 'mock:gn-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gn-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardNudgeOverlap')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gn-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:gn-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gn-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gn-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gn-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NAME_STOP_WORDS,
  declaredEvent,
  findCheckNameNeighbors,
  findOverlap,
  listCheckNames,
  listHookNames,
  main,
  nameTokens,
  sameEventCollisions,
  sharedPrefixSegments,
} =
  await import('../../../../.vowen/scripts/check/hooks-have-no-guard-nudge-overlap.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

afterEach(() => {
  process.argv = originalArgv
  process.exitCode = originalExitCode
  mockState.debugs = []
  mockState.fails = []
  mockState.warns = []
  rmSync(path.join(tmpRepo, '.claude'), { force: true, recursive: true })
  rmSync(path.join(tmpRepo, 'scripts'), { force: true, recursive: true })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpRepo, { force: true, recursive: true })
})

describe('directory and token helpers', () => {
  it('listHookNames skips missing dirs, _shared, dotfiles, files, and broken symlinks', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gn-hooks-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(listHookNames(path.join(dir, 'missing')), [])

    const hooksDir = path.join(dir, 'hooks')
    mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
    mkdirSync(path.join(hooksDir, '.hidden'), { recursive: true })
    mkdirSync(path.join(hooksDir, 'alpha-guard'), { recursive: true })
    mkdirSync(path.join(hooksDir, 'beta-nudge'), { recursive: true })
    writeFileSync(path.join(hooksDir, 'README.md'), 'not a dir', 'utf8')
    symlinkSync(
      path.join(hooksDir, 'does-not-exist'),
      path.join(hooksDir, 'broken-link'),
    )

    assert.deepEqual(listHookNames(hooksDir).toSorted(), [
      'alpha-guard',
      'beta-nudge',
    ])
  })

  it('sharedPrefixSegments counts leading matching segments', () => {
    assert.equal(
      sharedPrefixSegments(
        ['claude', 'md', 'size'],
        ['claude', 'md', 'prefer'],
      ),
      2,
    )
    assert.equal(sharedPrefixSegments(['a'], ['b']), 0)
    assert.equal(sharedPrefixSegments(['a', 'b'], ['a', 'b']), 2)
  })

  it('findOverlap classifies exact collisions and 2+-segment prefix pairs', () => {
    const report = findOverlap([
      'exact-match-guard',
      'exact-match-nudge',
      'exact-match-extra-nudge',
      'other-prefix-guard',
      'other-prefix-other-nudge',
      'claude-md-size-guard',
      'claude-md-tone-nudge',
      'claude-other-nudge',
      'aa-bb-guard',
      'unrelated-hook',
    ])

    assert.deepEqual(report.exactCollisions, ['exact-match'])
    assert.deepEqual(report.prefixPairs, [
      {
        guard: 'claude-md-size-guard',
        nudge: 'claude-md-tone-nudge',
        prefix: 'claude-md',
      },
      {
        guard: 'other-prefix-guard',
        nudge: 'other-prefix-other-nudge',
        prefix: 'other-prefix',
      },
    ])

    // Also ensure collisionSet.has(nudgeBase) branch is covered when guardBase !== nudgeBase
    const nudgeCollision = findOverlap([
      'foo-bar-guard',
      'foo-bar-nudge',
      'foo-baz-guard',
      'foo-bar-extra-guard',
      'alpha-beta-guard',
      'alpha-beta-nudge',
      'zeta-beta-guard',
      'alpha-beta-other-nudge',
      'z-first-second-guard',
      'a-first-second-nudge',
    ])
    assert.deepEqual(nudgeCollision.exactCollisions, ['alpha-beta', 'foo-bar'])
  })

  it('listCheckNames lists sorted .mts files excluding dotfiles and handles missing dirs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gn-checks-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(listCheckNames(path.join(dir, 'missing')), [])

    const checkDir = path.join(dir, 'check')
    mkdirSync(checkDir, { recursive: true })
    writeFileSync(path.join(checkDir, '.hidden.mts'), '', 'utf8')
    writeFileSync(path.join(checkDir, 'notes.md'), '', 'utf8')
    writeFileSync(path.join(checkDir, 'zeta-check.mts'), '', 'utf8')
    writeFileSync(path.join(checkDir, 'alpha-check.mts'), '', 'utf8')

    assert.deepEqual(listCheckNames(checkDir), ['alpha-check', 'zeta-check'])
  })

  it('nameTokens and findCheckNameNeighbors filter stop words and match 2+ shared tokens', () => {
    assert.ok(NAME_STOP_WORDS.includes('are'))
    assert.deepEqual(nameTokens('hooks-are-not-in-the-list'), ['hooks', 'list'])
    assert.deepEqual(
      findCheckNameNeighbors([
        'agent-config-is-hardened',
        'publish-config-is-hardened',
        'completely-different-check',
      ]),
      [
        {
          a: 'agent-config-is-hardened',
          b: 'publish-config-is-hardened',
          shared: ['config', 'hardened'],
        },
      ],
    )
  })
})

describe('declaredEvent and sameEventCollisions', () => {
  it('reads hook.event from module and returns undefined on missing or eventless modules', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gn-events-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const withEvent = path.join(dir, 'with-event.mts')
    writeFileSync(
      withEvent,
      "export const hook = { event: 'PreToolUse' }\n",
      'utf8',
    )
    assert.equal(await declaredEvent(withEvent), 'PreToolUse')

    const withoutEvent = path.join(dir, 'without-event.mts')
    writeFileSync(withoutEvent, 'export const hook = {}\n', 'utf8')
    assert.equal(await declaredEvent(withoutEvent), undefined)

    assert.equal(await declaredEvent(path.join(dir, 'missing.mts')), undefined)
  })

  it('keeps same-event or indeterminate collisions and drops different-event pairs', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gn-same-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    writeFile(
      path.join(dir, 'same-guard/index.mts'),
      "export const hook = { event: 'PreToolUse' }\n",
    )
    writeFile(
      path.join(dir, 'same-nudge/index.mts'),
      "export const hook = { event: 'PreToolUse' }\n",
    )
    writeFile(
      path.join(dir, 'diff-guard/index.mts'),
      "export const hook = { event: 'PreToolUse' }\n",
    )
    writeFile(
      path.join(dir, 'diff-nudge/index.mts'),
      "export const hook = { event: 'PostToolUse' }\n",
    )
    writeFile(
      path.join(dir, 'no-nudge-guard/index.mts'),
      "export const hook = { event: 'Stop' }\n",
    )
    writeFile(
      path.join(dir, 'no-guard-nudge/index.mts'),
      'export const x = 1\n',
    )

    const kept = await sameEventCollisions(dir, [
      'same',
      'diff',
      'no-nudge',
      'no-guard',
    ])
    assert.deepEqual(kept, ['same', 'no-nudge', 'no-guard'])
  })
})

describe('main and entrypoint', () => {
  it('registers SCRIPT_META with runMain at import time', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]!.meta.help, /--quiet/)
  })

  it('reports debugNs when clean and suppresses output with --quiet', async () => {
    mkdirSync(path.join(tmpRepo, '.claude/hooks/vowen/solo-guard'), {
      recursive: true,
    })

    process.argv = ['node', 'hooks-have-no-guard-nudge-overlap.mts']
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.warns.length, 0)
    assert.equal(mockState.debugs.length, 1)
    assert.match(mockState.debugs[0]![1], /no same-concern nudge\/guard/)

    mockState.debugs = []
    process.argv = ['node', 'hooks-have-no-guard-nudge-overlap.mts', '--quiet']
    await main()
    assert.equal(mockState.debugs.length, 0)
  })

  it('logs advisory warnings for shared-prefix hook pairs and check-name neighbors', async () => {
    mkdirSync(path.join(tmpRepo, '.claude/hooks/vowen/tone-style-guard'), {
      recursive: true,
    })
    mkdirSync(
      path.join(tmpRepo, '.claude/hooks/vowen/tone-style-extra-nudge'),
      {
        recursive: true,
      },
    )
    writeFile(
      path.join(tmpRepo, 'scripts/vowen/check/alpha-policy-check.mts'),
      '',
    )
    writeFile(
      path.join(tmpRepo, 'scripts/vowen/check/beta-policy-check.mts'),
      '',
    )

    process.argv = ['node', 'hooks-have-no-guard-nudge-overlap.mts']
    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.warns.length, 4)
    assert.match(mockState.warns[0]!, /shared-prefix pairs/)
    assert.match(
      mockState.warns[1]!,
      /tone-style-guard \/ tone-style-extra-nudge/,
    )
    assert.match(mockState.warns[2]!, /1 check-name neighbour pair/)
    assert.match(mockState.warns[3]!, /alpha-policy-check \/ beta-policy-check/)
  })

  it('fails with exitCode 1 on same-event collisions and skips debugNs', async () => {
    writeFile(
      path.join(tmpRepo, '.claude/hooks/vowen/dup-item-guard/index.mts'),
      "export const hook = { event: 'PreToolUse' }\n",
    )
    writeFile(
      path.join(tmpRepo, '.claude/hooks/vowen/dup-item-nudge/index.mts'),
      "export const hook = { event: 'PreToolUse' }\n",
    )

    process.argv = ['node', 'hooks-have-no-guard-nudge-overlap.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 2)
    assert.match(mockState.fails[0]!, /same-concern nudge \+ guard/)
    assert.match(
      mockState.fails[1]!,
      /dup-item-guard AND dup-item-nudge both exist/,
    )
    assert.equal(mockState.debugs.length, 0)
  })
})
