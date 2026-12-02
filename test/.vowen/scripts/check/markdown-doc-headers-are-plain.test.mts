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

interface DocHeadersMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.markdownDocHeadersArePlain')
const state: DocHeadersMockState = {
  debugs: [],
  errors: [],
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
  path.join(SCRIPTS_DIR, 'check/markdown-doc-headers-are-plain.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:doc-headers-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:doc-headers-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:doc-headers-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:doc-headers-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:doc-headers-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:doc-headers-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownDocHeadersArePlain')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:doc-headers-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownDocHeadersArePlain')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:doc-headers-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownDocHeadersArePlain')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:doc-headers-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.markdownDocHeadersArePlain')].isMain
          }
        `,
      }
    }
    if (url === 'mock:doc-headers-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.markdownDocHeadersArePlain')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { collectMtsFiles, findMangledHeaders, headerWouldMangle } =
  await import('../../../../.vowen/scripts/check/markdown-doc-headers-are-plain.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-doc-headers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('markdown-doc-headers-are-plain', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.fails = []
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('classifies plain, symbol JSDoc, and markdown-bearing file-doc headers', () => {
    assert.equal(headerWouldMangle('export const plain = 1\n'), false)
    assert.equal(
      headerWouldMangle(
        ['/*', ' * @file Plain header', ' * - bullet item', ' */'].join('\n'),
      ),
      false,
    )
    assert.equal(
      headerWouldMangle(
        [
          '#!/usr/bin/env node',
          '/**',
          ' * @file No markdown lists here.',
          ' */',
          'import fs from "node:fs"',
        ].join('\n'),
      ),
      false,
    )
    assert.equal(
      headerWouldMangle(
        [
          '#!/usr/bin/env node',
          '/**',
          ' * @file File doc with markdown list',
          ' * - item one',
          ' */',
          'export function tagged() {}',
        ].join('\n'),
      ),
      true,
    )
    assert.equal(
      headerWouldMangle(
        [
          '/**',
          ' * Untagged file doc followed by import',
          ' * > blockquote line',
          ' */',
          'import path from "node:path"',
        ].join('\n'),
      ),
      true,
    )
    assert.equal(
      headerWouldMangle(
        [
          '/**',
          ' * Symbol JSDoc with numbered list',
          ' * 1. first step',
          ' */',
          'export async function documentedApi() {}',
        ].join('\n'),
      ),
      false,
    )
  })

  it('collects .mts files recursively while skipping dist, node_modules, and broken symlinks', t => {
    const dir = makeTempDir(t)

    assert.deepEqual(collectMtsFiles(path.join(dir, 'does-not-exist')), [])

    writeFile(path.join(dir, 'a.mts'), 'export {}\n')
    writeFile(path.join(dir, 'nested/b.mts'), 'export {}\n')
    writeFile(path.join(dir, 'nested/ignored.ts'), 'export {}\n')
    writeFile(path.join(dir, 'dist/compiled.mts'), 'export {}\n')
    writeFile(path.join(dir, 'node_modules/pkg/index.mts'), 'export {}\n')
    symlinkSync(
      path.join(dir, 'nonexistent-target'),
      path.join(dir, 'broken.mts'),
    )

    const collected = collectMtsFiles(dir)
      .map(file => path.relative(dir, file))
      .toSorted()
    assert.deepEqual(collected, ['a.mts', path.join('nested', 'b.mts')])
  })

  it('finds mangled headers across canonical trees and drives main() via runMain', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    writeFile(
      path.join(root, 'template/base/universal/clean.mts'),
      ['/*', ' * @file Clean plain header', ' * - bullet', ' */'].join('\n'),
    )
    writeFile(
      path.join(root, 'scripts/repo/also-clean.mts'),
      [
        '/**',
        ' * Symbol JSDoc',
        ' * - bullet',
        ' */',
        'export const value = 1',
      ].join('\n'),
    )

    assert.deepEqual(findMangledHeaders(root), [])

    // Clean non-quiet
    process.argv = ['node', 'markdown-doc-headers-are-plain.mts']
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[markdown-doc-headers-are-plain] file-doc headers with markdown are plain `/* */` blocks.',
      ],
    ])

    // Clean --quiet
    state.debugs = []
    process.argv = ['node', 'markdown-doc-headers-are-plain.mts', '--quiet']
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.equal(state.debugs.length, 0)

    // Failing run with offenders in both canonical trees
    writeFile(
      path.join(root, 'template/base/universal/bad-template.mts'),
      ['/**', ' * @file Bad template header', ' * - item', ' */'].join('\n'),
    )
    writeFile(
      path.join(root, 'scripts/repo/bad-script.mts'),
      ['/**', ' * Bad script header', ' * 1. step', ' */'].join('\n'),
    )

    assert.deepEqual(findMangledHeaders(root), [
      'scripts/repo/bad-script.mts',
      'template/base/universal/bad-template.mts',
    ])

    process.argv = ['node', 'markdown-doc-headers-are-plain.mts']
    assert.equal(state.runMainCalls[0]!.fn(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 3)
    assert.match(state.fails[0]!, /file-doc headers with markdown are JSDoc/)
    assert.equal(state.fails[1], '  scripts/repo/bad-script.mts')
    assert.equal(state.fails[2], '  template/base/universal/bad-template.mts')
    assert.equal(state.errors.length, 2)
  })
})
