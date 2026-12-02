import assert from 'node:assert/strict'
import test from 'node:test'

import {
  scanDocsPnpmFirst,
  scanNpxDlx,
  scanPackageJsonPnpmOverrides,
  suggestNpxReplacement,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-package-conventions.mts'

test('scanPackageJsonPnpmOverrides ignores invalid JSON and missing or empty overrides', () => {
  assert.deepEqual(scanPackageJsonPnpmOverrides('{not valid json'), [])
  assert.deepEqual(scanPackageJsonPnpmOverrides('null'), [])
  assert.deepEqual(scanPackageJsonPnpmOverrides('{"name": "pkg"}'), [])
  assert.deepEqual(scanPackageJsonPnpmOverrides('{"pnpm": null}'), [])
  assert.deepEqual(scanPackageJsonPnpmOverrides('{"pnpm": "10.0.0"}'), [])
  assert.deepEqual(
    scanPackageJsonPnpmOverrides('{"pnpm": {"overrides": null}}'),
    [],
  )
  assert.deepEqual(
    scanPackageJsonPnpmOverrides('{"pnpm": {"overrides": "bad"}}'),
    [],
  )
  assert.deepEqual(
    scanPackageJsonPnpmOverrides('{"pnpm": {"overrides": {}}}'),
    [],
  )
})

test('scanPackageJsonPnpmOverrides flags non-empty pnpm.overrides and points to its line', () => {
  const json = [
    '{',
    '  "name": "pkg",',
    '  "pnpm": {',
    '    "overrides": {',
    '      "foo": "1.0.0"',
    '    }',
    '  }',
    '}',
  ].join('\n')

  assert.deepEqual(scanPackageJsonPnpmOverrides(json), [
    { lineNumber: 4, line: '"overrides": {' },
  ])
})

test('scanPackageJsonPnpmOverrides falls back to line 1 when overrides key is escaped', () => {
  const escaped = '{"pnpm":{"\\u006fverrides":{"foo":"1.0.0"}}}'
  assert.deepEqual(scanPackageJsonPnpmOverrides(escaped), [
    { lineNumber: 1, line: '"pnpm": { "overrides": { … } }' },
  ])
})

test('suggestNpxReplacement converts dlx, pnx, and npx invocations to node_modules/.bin', () => {
  assert.equal(
    suggestNpxReplacement('pnpm dlx oxlint --fix'),
    'node_modules/.bin/oxlint --fix',
  )
  assert.equal(
    suggestNpxReplacement('yarn dlx vitest run'),
    'node_modules/.bin/vitest run',
  )
  assert.equal(
    suggestNpxReplacement('pnx tsc --noEmit'),
    'node_modules/.bin/tsc --noEmit',
  )
  assert.equal(
    suggestNpxReplacement('npx oxfmt --check .'),
    'node_modules/.bin/oxfmt --check .',
  )
  assert.equal(suggestNpxReplacement('npx'), 'node_modules/.bin/')
})

test('scanNpxDlx flags runtime npx/yarn dlx usage and ignores allowed forms and docs', () => {
  const text = [
    'const run = "npx oxlint --check"',
    'const yarnRun = "yarn dlx vitest"',
    'const allowedPnpm = "pnpm dlx oxlint"',
    'const allowedPnx = "pnx oxlint"',
    'const bareSingle = "npx"',
    "const bareSingle2 = 'yarn dlx'",
    'const bareTpl = `npx`',
    'const key = { "socket-npx": 1, "dev:npx": "VOWEN_CLI_MODE=npx node" }',
    'const ident = "cmd-npx-helper npx-helper npx:foo"',
    '// npx oxlint',
    '/*',
    'yarn dlx vitest',
    '*/',
    '/** @example npx oxlint */',
    'Run `npx oxlint` in prose',
    'const suppressed = "npx oxlint" // oxlint-disable-line vowen/no-npx-dlx',
    'const alsoFlagged = cmd === "npx" && run("npx foo")',
  ].join('\n')

  assert.deepEqual(scanNpxDlx(text), [
    {
      lineNumber: 1,
      line: 'const run = "npx oxlint --check"',
      suggested: 'const run = "node_modules/.bin/oxlint --check"',
    },
    {
      lineNumber: 2,
      line: 'const yarnRun = "yarn dlx vitest"',
      suggested: 'const yarnRun = "node_modules/.bin/vitest"',
    },
    {
      lineNumber: 17,
      line: 'const alsoFlagged = cmd === "npx" && run("npx foo")',
      suggested:
        'const alsoFlagged = cmd === "node_modules/.bin/" && run("node_modules/.bin/foo")',
    },
  ])
})

test('scanDocsPnpmFirst warns on npm/yarn fences without leading pnpm and ignores compliant/suppressed ones', () => {
  const md = [
    'Inline `npm install foo` in prose is ignored.',
    '',
    '```sh',
    'pnpm add foo',
    'npm install foo',
    '```',
    '',
    '```sh',
    '$ npm install bar',
    'npm add baz',
    '```',
    '',
    '~~~bash',
    'yarn add qux',
    '~~~',
    '',
    '```sh',
    'yarn install',
    'pnpm install',
    '```',
    '',
    '<!-- oxlint-disable-next-line socket/docs-lead-with-pnpm -->',
    '```sh',
    'npm i suppressed-above',
    '```',
    '',
    '```sh',
    '# oxlint-disable-next-line socket/docs-lead-with-pnpm',
    'npm install suppressed-inside',
    '```',
    '',
    '<!-- oxlint-disable-next-line socket/docs-lead-with-pnpm -->',
    'Not directly above a fence.',
    '',
    '```sh',
    'yarn dev',
  ].join('\n')

  assert.deepEqual(scanDocsPnpmFirst(md), [
    {
      lineNumber: 9,
      line: '$ npm install bar',
      suggested: '$ pnpm install bar',
    },
    {
      lineNumber: 14,
      line: 'yarn add qux',
      suggested: 'pnpm add qux',
    },
    {
      lineNumber: 36,
      line: 'yarn dev',
      suggested: 'yarn dev',
    },
  ])

  assert.deepEqual(scanDocsPnpmFirst('```sh\necho ok\n```'), [])
  assert.deepEqual(scanDocsPnpmFirst('```sh\necho ok'), [])
})
