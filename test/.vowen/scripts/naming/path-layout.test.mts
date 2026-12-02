import assert from 'node:assert/strict'
import test from 'node:test'

import { inspectPathLayout } from '../../../../.vowen/scripts/naming/path-layout.mts'

test('inspectPathLayout ignores never-gated, non-script, and non-paths files', () => {
  assert.deepEqual(
    inspectPathLayout([
      'dist/scripts/vowen/foo/paths/bar.mts',
      'src/paths/something.mts',
      'scripts/vowen/naming/module.mts',
      'template/base/universal/scripts/repo/naming/module.mts',
    ]),
    [],
  )
})

test('inspectPathLayout validates layout without source map', () => {
  const findings = inspectPathLayout([
    'scripts/vowen/paths.mts',
    'scripts/vowen/paths/pack.mts',
    'scripts/vowen/paths/pack/util.mts',
    'scripts/vowen/pack/build.mts',
    'scripts/vowen/paths/missing/util.mts',
    'scripts/vowen/alpha/paths/extra.mts',
    'template/base/universal/scripts/repo/alpha/paths/nested.ts',
  ])

  assert.deepEqual(findings, [
    {
      file: 'scripts/vowen/paths/missing/util.mts',
      code: 'unknown-path-domain',
      expected: 'a domain present below scripts/vowen/',
    },
    {
      file: 'scripts/vowen/alpha/paths/extra.mts',
      code: 'nested-path-directory',
      expected: 'scripts/vowen/paths/alpha/extra.mts',
    },
    {
      file: 'template/base/universal/scripts/repo/alpha/paths/nested.ts',
      code: 'nested-path-directory',
      expected: 'template/base/universal/scripts/repo/paths/alpha/nested.ts',
    },
  ])
})

test('inspectPathLayout reports unknown-path-classification when source is missing or unparseable', () => {
  const sources = new Map<string, string>([
    ['scripts/vowen/paths/unparseable.mts', 'export function ('],
  ])

  const findings = inspectPathLayout(
    [
      'scripts/vowen/paths/missing-source.mts',
      'scripts/vowen/paths/unparseable.mts',
    ],
    sources,
  )

  assert.deepEqual(findings, [
    {
      file: 'scripts/vowen/paths/missing-source.mts',
      code: 'unknown-path-classification',
      expected: 'source content to classify the path provider',
    },
    {
      file: 'scripts/vowen/paths/unparseable.mts',
      code: 'unknown-path-classification',
      expected: 'parseable source to classify a path provider',
    },
  ])
})

test('inspectPathLayout classifies AST path definitions across imports, factories, and constants', () => {
  const files = [
    // 1. Default node:path import + exported function returning path.join() + conditional
    'scripts/vowen/doma/paths/default-join.mts',
    'scripts/vowen/doma/index.mts',
    // 2. Named node:path import (join/resolve) + canonical paths import + exported constant
    'scripts/vowen/domb/paths/named-const.mts',
    'scripts/vowen/domb/index.mts',
    // 3. Namespace node:path import + object expression + logical expression + TSAsExpression + AwaitExpression
    'scripts/vowen/domc/paths/object-paths.mts',
    'scripts/vowen/domc/index.mts',
    // 4. Local factory calling earlier local factory and bare identifier return
    'scripts/vowen/domd/paths/chained.mts',
    'scripts/vowen/domd/index.mts',
    // 5. Function with loop -> rejected as path provider
    'scripts/vowen/dome/paths/with-loop.mts',
    // 6. Function with fs probe (identifier and member call) -> rejected as path provider
    'scripts/vowen/domf/paths/with-fs.mts',
    // 7. Non-path module (unrelated function & constant) -> rejected as path provider
    'scripts/vowen/domg/paths/non-path.mts',
  ]

  const sources = new Map<string, string>([
    [
      'scripts/vowen/doma/paths/default-join.mts',
      `
      import path from 'node:path'
      export function appDir(flag: boolean): string {
        return flag ? path.join('a', 'b') : path.resolve('c')
      }
      `,
    ],
    [
      'scripts/vowen/domb/paths/named-const.mts',
      `
      import { join, resolve } from 'node:path'
      import { baseRoot } from '../paths/util.mts'
      export const BUILD_DIR = join(baseRoot(), 'build')
      export const OTHER_FILE = resolve('x')
      `,
    ],
    [
      'scripts/vowen/domc/paths/object-paths.mts',
      `
      import * as p from 'node:path'
      import { rootDir } from './paths/root.mts'
      export async function layoutPaths(override?: string) {
        const unused = () => {}
        return {
          root: override || rootDir as string,
          sub: await p.join('a', 'b'),
        }
      }
      `,
    ],
    [
      'scripts/vowen/domd/paths/chained.mts',
      `
      import { baseRoot } from '../paths/base.mts'
      export function rootPath() {
        return baseRoot
      }
      export function childFile() {
        return rootPath()
      }
      `,
    ],
    [
      'scripts/vowen/dome/paths/with-loop.mts',
      `
      import path from 'node:path'
      export function scanDir(items: string[]) {
        for (const item of items) {
          void item
        }
        return path.join('a')
      }
      `,
    ],
    [
      'scripts/vowen/domf/paths/with-fs.mts',
      `
      import fs, { existsSync } from 'node:fs'
      import path from 'node:path'
      export function probedDir() {
        if (existsSync('x') || fs.statSync('y') || fs['statSync']('z')) {
          return path.join('a')
        }
        return path.join('b')
      }
      `,
    ],
    [
      'scripts/vowen/domg/paths/non-path.mts',
      `
      import path from 'node:path'
      export function helperName() {
        return 'not-a-path'
      }
      export function emptyPath() {}
      export function literalNumberPath() {
        return 123
      }
      export function computedPath() {
        return path['join']('a')
      }
      export const CONFIG_DIR = 'plain-string'
      export const { destructured } = { destructured: path.join('a') }
      export const UNINITIALIZED_PATH = undefined
      function privatePath() {
        return path.join('hidden')
      }
      `,
    ],
  ])

  const findings = inspectPathLayout(files, sources)
  assert.deepEqual(findings, [
    {
      file: 'scripts/vowen/doma/paths/default-join.mts',
      code: 'nested-path-directory',
      expected: 'scripts/vowen/paths/doma/default-join.mts',
    },
    {
      file: 'scripts/vowen/domb/paths/named-const.mts',
      code: 'nested-path-directory',
      expected: 'scripts/vowen/paths/domb/named-const.mts',
    },
    {
      file: 'scripts/vowen/domc/paths/object-paths.mts',
      code: 'nested-path-directory',
      expected: 'scripts/vowen/paths/domc/object-paths.mts',
    },
    {
      file: 'scripts/vowen/domd/paths/chained.mts',
      code: 'nested-path-directory',
      expected: 'scripts/vowen/paths/domd/chained.mts',
    },
  ])
})
