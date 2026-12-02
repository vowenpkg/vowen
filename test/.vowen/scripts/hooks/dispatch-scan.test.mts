import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  collectEligibleHooks,
  parseEvents,
  parseHookSource,
  parseTriggers,
} from '../../../../.vowen/scripts/hooks/dispatch-scan.mts'

describe('parseEvents', () => {
  it('parses array events in declared order and strips quotes', () => {
    const source = `
      export const hook = defineHook({
        event: ['PreToolUse', "Stop", ''],
      })
    `
    assert.deepEqual(parseEvents(source), ['PreToolUse', 'Stop'])
  })

  it('falls back to single event or PreToolUse when array is empty', () => {
    assert.deepEqual(parseEvents(`event: ['']`), ['PreToolUse'])
    assert.deepEqual(parseEvents(`event: []`), ['PreToolUse'])
    assert.deepEqual(parseEvents(`event: 'SessionStart'`), ['SessionStart'])
    assert.deepEqual(parseEvents(`event: "PostToolUse"`), ['PostToolUse'])
    assert.deepEqual(parseEvents(`const x = 1`), ['PreToolUse'])
  })
})

describe('parseTriggers', () => {
  it('returns empty array when no triggers are declared or array is missing', () => {
    assert.deepEqual(parseTriggers('const x = 1'), [])
    assert.deepEqual(parseTriggers('export const triggers'), [])
    assert.deepEqual(parseTriggers('export const triggers = ref'), [])
    assert.deepEqual(parseTriggers('triggers: []'), [])
  })

  it('parses exported triggers skipping type annotation brackets', () => {
    const source = `
      export const triggers: readonly string[] = [
        'rm -rf',
        "git push --force",
        ']52;',
      ]
      const ignored = ['after']
    `
    assert.deepEqual(parseTriggers(source), [
      'rm -rf',
      'git push --force',
      ']52;',
    ])
  })

  it('parses inline triggers and handles escaped characters and trailing backslash', () => {
    const inline = `
      defineHook({
        triggers: ['foo\\'bar', "baz\\\\qux", "a(b)=c"],
      })
    `
    assert.deepEqual(parseTriggers(inline), ["foo'bar", 'baz\\qux', 'a(b)=c'])

    const trailingEscape = `triggers: ['abc\\`
    assert.deepEqual(parseTriggers(trailingEscape), [])
  })
})

describe('parseHookSource', () => {
  it('returns undefined when entrypoint guard or defineHook export is missing', () => {
    assert.equal(
      parseHookSource('no-guard', 'export const hook = defineHook({})'),
      undefined,
    )
    assert.equal(
      parseHookSource('no-export', 'void runHook(hook, import.meta.url)'),
      undefined,
    )
  })

  it('parses eligible hook metadata with flags, tools, events, and triggers', () => {
    const source = `
      /**
       * @dispatch-snapshot-exclude
       */
      export const hook = defineHook({
        event: ['PreToolUse', 'Stop'],
        matcher: ['Bash', "Write", ''],
        global: true,
        triggers: ['curl', 'wget'],
      })
      void runHook(hook, import.meta.url)
    `
    const parsed = parseHookSource('net-guard', source)
    assert.ok(parsed)
    assert.equal(Object.getPrototypeOf(parsed), null)
    assert.deepEqual(
      { ...parsed },
      {
        events: ['PreToolUse', 'Stop'],
        global: true,
        name: 'net-guard',
        snapshotExcluded: true,
        tools: ['Bash', 'Write'],
        triggers: ['curl', 'wget'],
      },
    )
  })

  it('defaults optional fields and ignores non-standalone global mentions', () => {
    const source = `
      // global: true
      const nested = { global: true }
      export const hook = defineHook({
        event: 'Stop',
      })
      void runHook(hook, import.meta.url)
    `
    const parsed = parseHookSource('minimal-hook', source)
    assert.ok(parsed)
    assert.deepEqual(
      { ...parsed },
      {
        events: ['Stop'],
        global: false,
        name: 'minimal-hook',
        snapshotExcluded: false,
        tools: [],
        triggers: [],
      },
    )
  })
})

describe('collectEligibleHooks', () => {
  it('collects bundle-safe hooks sorted by name and skips non-eligible entries', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vowen-dispatch-scan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(path.join(dir, 'README.md'), 'not a directory')
    mkdirSync(path.join(dir, '_shared'))
    writeFileSync(
      path.join(dir, '_shared', 'index.mts'),
      `export const hook = defineHook({})\nvoid runHook(hook, import.meta.url)\n`,
    )
    mkdirSync(path.join(dir, 'missing-index'))
    mkdirSync(path.join(dir, 'not-eligible'))
    writeFileSync(
      path.join(dir, 'not-eligible', 'index.mts'),
      'export const helper = 1\n',
    )

    mkdirSync(path.join(dir, 'zeta-hook'))
    writeFileSync(
      path.join(dir, 'zeta-hook', 'index.mts'),
      [
        'export const hook = defineHook({',
        "  event: 'Stop',",
        '  global: true,',
        '})',
        'void runHook(hook, import.meta.url)',
      ].join('\n'),
    )

    mkdirSync(path.join(dir, 'alpha-hook'))
    writeFileSync(
      path.join(dir, 'alpha-hook', 'index.mts'),
      `export const hook = defineHook({ matcher: ['Edit'] })\nvoid runHook(hook, import.meta.url)\n`,
    )

    mkdirSync(path.join(dir, 'mid-hook'))
    writeFileSync(
      path.join(dir, 'mid-hook', 'index.mts'),
      `export const hook = defineHook({ event: 'PreToolUse' })\nvoid runHook(hook, import.meta.url)\n`,
    )

    const hooks = collectEligibleHooks(dir)
    assert.deepEqual(
      hooks.map(h => h.name),
      ['alpha-hook', 'mid-hook', 'zeta-hook'],
    )
    assert.equal(hooks[0]!.tools[0], 'Edit')
    assert.equal(hooks[2]!.global, true)
  })

  it('returns empty array for an empty hooks directory', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vowen-dispatch-scan-empty-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    assert.deepEqual(collectEligibleHooks(dir), [])
  })
})
