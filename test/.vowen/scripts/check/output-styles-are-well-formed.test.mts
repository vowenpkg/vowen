import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface StyleMockState {
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.outputStylesAreWellFormed')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-output-styles-root-'),
)

const state: StyleMockState = {
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/output-styles-are-well-formed.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?output-styles-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.outputStylesAreWellFormed')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.outputStylesAreWellFormed')]
          const logger = {
            fail: msg => s.fails.push(String(msg)),
            log: msg => s.logs.push(String(msg)),
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.outputStylesAreWellFormed')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.outputStylesAreWellFormed')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, nameMatchesFile, OUTPUT_STYLES_DIR, scan, styleDefects } =
  await import('../../../../.vowen/scripts/check/output-styles-are-well-formed.mts')

function writeStyle(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

describe('output-styles-are-well-formed', () => {
  afterEach(() => {
    state.fails.length = 0
    state.logs.length = 0
    state.setRepoRoot?.(tempRoot)
    process.exitCode = undefined
  })

  it('matches frontmatter names to filenames ignoring case and separators', () => {
    assert.equal(nameMatchesFile('Vowen', 'vowen.md'), true)
    assert.equal(nameMatchesFile('My_Cool-Style', 'my cool style.md'), true)
    assert.equal(nameMatchesFile('Other', 'vowen.md'), false)
  })

  it('reports every defect shape in styleDefects and accepts valid styles', () => {
    assert.deepEqual(
      styleDefects('.claude/output-styles/none.md', 'Just prose'),
      [
        {
          file: '.claude/output-styles/none.md',
          reason:
            'no `---` frontmatter block, so it cannot be selected by name at all',
        },
      ],
    )

    assert.deepEqual(
      styleDefects('.claude/output-styles/empty.md', '---\n---\n'),
      [
        {
          file: '.claude/output-styles/empty.md',
          reason:
            'no `---` frontmatter block, so it cannot be selected by name at all',
        },
      ],
    )

    assert.deepEqual(
      styleDefects('.claude/output-styles/missing.md', '---\nother: 1\n---\n'),
      [
        {
          file: '.claude/output-styles/missing.md',
          reason:
            'no `name:`, and the style is selected by name rather than path',
        },
        {
          file: '.claude/output-styles/missing.md',
          reason: 'no `description:`, which leaves the picker a blank row',
        },
        {
          file: '.claude/output-styles/missing.md',
          reason:
            'frontmatter only, no prose - selecting it would change nothing',
        },
      ],
    )

    const longDesc = 'x'.repeat(181)
    assert.deepEqual(
      styleDefects(
        '.claude/output-styles/bad.md',
        `---\nname: Wrong\ndescription: ${longDesc}\n---\nSome prose\n`,
      ),
      [
        {
          file: '.claude/output-styles/bad.md',
          reason:
            '`name: Wrong` does not address bad.md, so the file a reader opens is not the style they selected',
        },
        {
          file: '.claude/output-styles/bad.md',
          reason:
            '`description:` is 181 chars; keep it <= 180 so a cross-agent picker does not truncate it',
        },
      ],
    )

    assert.deepEqual(
      styleDefects(
        '.claude/output-styles/good.md',
        '---\nname: Good\ndescription: Short description.\n---\nUse short sentences.\n',
      ),
      [],
    )
  })

  it('scans repo root or template base, ignores non-md and unreadable entries', t => {
    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-styles-empty-'))
    t.after(() => rmSync(emptyRoot, { force: true, recursive: true }))
    assert.deepEqual(scan(emptyRoot), [])

    const directRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-styles-direct-'),
    )
    t.after(() => rmSync(directRoot, { force: true, recursive: true }))
    writeStyle(
      directRoot,
      path.join(OUTPUT_STYLES_DIR, 'notes.txt'),
      'ignored non-md',
    )
    mkdirSync(path.join(directRoot, OUTPUT_STYLES_DIR, 'dir.md'), {
      recursive: true,
    })
    writeStyle(
      directRoot,
      path.join(OUTPUT_STYLES_DIR, 'vowen.md'),
      '---\nname: Vowen\ndescription: Concise.\n---\nBe concise.\n',
    )
    assert.deepEqual(scan(directRoot), [])

    const templateRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-styles-tmpl-'),
    )
    t.after(() => rmSync(templateRoot, { force: true, recursive: true }))
    writeStyle(
      templateRoot,
      path.join('template', 'base', 'universal', OUTPUT_STYLES_DIR, 'bad.md'),
      '---\nname: Other\n---\n',
    )
    const defects = scan(templateRoot)
    assert.equal(defects.length, 3)
    assert.equal(defects[0]!.file, path.join(OUTPUT_STYLES_DIR, 'bad.md'))
  })

  it('main logs success or fails with defects and honors --quiet', t => {
    const okRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-styles-ok-'))
    t.after(() => rmSync(okRoot, { force: true, recursive: true }))
    state.setRepoRoot?.(okRoot)

    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.fails, [])
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0]!, /every output style declares/)

    const badRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-styles-bad-'))
    t.after(() => rmSync(badRoot, { force: true, recursive: true }))
    writeStyle(
      badRoot,
      path.join(OUTPUT_STYLES_DIR, 'broken.md'),
      'no frontmatter',
    )
    state.setRepoRoot?.(badRoot)

    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /broken\.md - no `---` frontmatter block/)

    state.fails.length = 0
    state.logs.length = 0
    const preloadPath = path.join(okRoot, 'preload.mjs')
    writeFileSync(
      preloadPath,
      `
      import { registerHooks } from 'node:module'
      import { pathToFileURL } from 'node:url'
      const pathsUrl = ${JSON.stringify(PATHS_URL)}
      const okRoot = ${JSON.stringify(okRoot)}
      registerHooks({
        resolve(specifier, context, nextResolve) {
          const resolved = nextResolve(specifier, context)
          if (resolved.url === pathsUrl) {
            return { ...resolved, url: resolved.url + '?quiet-child=1' }
          }
          return resolved
        },
        load(url, context, nextLoad) {
          if (url === pathsUrl + '?quiet-child=1') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export const REPO_ROOT = ' + JSON.stringify(okRoot),
            }
          }
          return nextLoad(url, context)
        },
      })
      `,
      'utf8',
    )
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preloadPath).href,
        path.join(SCRIPTS_DIR, 'check/output-styles-are-well-formed.mts'),
        '--quiet',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(child.status, 0)
    assert.equal(child.stdout.trim(), '')
    assert.equal(child.stderr.trim(), '')
  })

  it('registers CLI entrypoint with runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /output-styles/)
    assert.equal(meta.json, 'result')
    fn()
    assert.equal(process.exitCode, 0)
  })
})
