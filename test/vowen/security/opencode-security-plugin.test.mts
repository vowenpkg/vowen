import assert from 'node:assert/strict'
import test from 'node:test'

import {
  LEXER_STATE,
  VowenSecurityPlugin,
  createOpencodeSecurityPlugin,
  extractInstallPackages,
  splitShellSegments,
} from '../../../packages/opencode-security-plugin/index.mts'

test('extractInstallPackages parses pinned specs across supported package managers', () => {
  const cases = [
    ['npm install lodash@4.17.21', [{ name: 'lodash', version: '4.17.21' }]],
    ['npm i chalk@5.3.0', [{ name: 'chalk', version: '5.3.0' }]],
    ['pnpm add zod@3.24.1', [{ name: 'zod', version: '3.24.1' }]],
    ['yarn add react@19.0.0', [{ name: 'react', version: '19.0.0' }]],
    ['bun add hono@4.7.0', [{ name: 'hono', version: '4.7.0' }]],
    ['vlt install tap@21.0.0', [{ name: 'tap', version: '21.0.0' }]],
    ['aube install vitest@3.0.0', [{ name: 'vitest', version: '3.0.0' }]],
    ['zpm add undici@7.0.0', [{ name: 'undici', version: '7.0.0' }]],
  ]

  for (const [command, expected] of cases) {
    assert.deepEqual(extractInstallPackages(command), expected)
  }
})

test('extractInstallPackages handles scoped packages, flags, quotes, and compounds', () => {
  assert.deepEqual(
    extractInstallPackages(
      'pnpm --filter @repo/app add -D @scope/pkg@1.2.3-beta.1+build.5 "lodash@4.17.21"',
    ),
    [
      { name: '@scope/pkg', version: '1.2.3-beta.1+build.5' },
      { name: 'lodash', version: '4.17.21' },
    ],
  )

  assert.deepEqual(
    extractInstallPackages(
      'NODE_ENV=dev /usr/local/bin/npm i --registry https://registry.npmjs.org -- lodash@4.17.21 && bun add zod@3.24.1 zod@3.24.1',
    ),
    [
      { name: 'lodash', version: '4.17.21' },
      { name: 'zod', version: '3.24.1' },
    ],
  )
})

test('extractInstallPackages skips flags, paths, URLs, unpinned specs, and non-installs', () => {
  assert.deepEqual(
    extractInstallPackages(
      'npm install -D --save-exact --tag latest ./local-pkg ../other /tmp/pkg@1.0.0 file:./tarball.tgz https://example.com/pkg@1.0.0.tgz github:user/repo#1.0.0 lodash @scope/pkg lodash@^4.17.21 lodash@latest pkg@1.2',
    ),
    [],
  )
  assert.deepEqual(extractInstallPackages('npm test'), [])
  assert.deepEqual(extractInstallPackages('pnpm run build && yarn lint'), [])
  assert.deepEqual(extractInstallPackages('FOO=bar && echo ok\n'), [])
  assert.deepEqual(extractInstallPackages(''), [])
  assert.deepEqual(extractInstallPackages(null), [])
})

test('extractInstallPackages handles escapes, single quotes, unterminated quotes, and separators', () => {
  assert.deepEqual(
    extractInstallPackages(
      "npm -y --prefix /tmp install lodash\\@4.17.21 \"chalk\\@5.3.0\" 'zod@3.24.1'\nFOO=bar; echo noop | cat & npm install 'react@19.0.0",
    ),
    [
      { name: 'lodash', version: '4.17.21' },
      { name: 'chalk', version: '5.3.0' },
      { name: 'zod', version: '3.24.1' },
      { name: 'react', version: '19.0.0' },
    ],
  )
  assert.deepEqual(
    extractInstallPackages('npm install "bad\\"pkg" || pnpm add \'a\\b\''),
    [],
  )
})

test('createOpencodeSecurityPlugin blocks fatal advisories on bash and shell tools', async () => {
  const scanned = []
  const plugin = createOpencodeSecurityPlugin({
    scanner: {
      scan: async input => {
        scanned.push(input)
        return [
          {
            level: 'fatal',
            package: 'evil-pkg',
            description: 'Known malicious release.',
          },
          {
            level: 'warn',
            package: 'good-pkg',
            description: 'Has install script.',
          },
        ]
      },
    },
  })

  await assert.rejects(
    plugin['tool.execute.before'](
      { tool: 'bash' },
      { args: { command: 'npm install evil-pkg@1.0.0 good-pkg@2.0.0' } },
    ),
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /evil-pkg: Known malicious release/u)
      assert.doesNotMatch(error.message, /good-pkg/u)
      return true
    },
  )

  await assert.rejects(
    plugin['tool.execute.before'](
      { tool: 'shell', args: { command: 'pnpm add evil-pkg@1.0.0' } },
      {},
    ),
    /evil-pkg: Known malicious release/u,
  )

  assert.deepEqual(scanned, [
    {
      packages: [
        { name: 'evil-pkg', version: '1.0.0' },
        { name: 'good-pkg', version: '2.0.0' },
      ],
    },
    {
      packages: [{ name: 'evil-pkg', version: '1.0.0' }],
    },
  ])
})

test('createOpencodeSecurityPlugin allows clean and warn-only packages', async () => {
  let calls = 0
  const cleanPlugin = createOpencodeSecurityPlugin({
    scanner: {
      scan: async () => {
        calls += 1
        return []
      },
    },
  })

  await cleanPlugin['tool.execute.before'](
    { tool: 'bash' },
    { args: { command: 'npm install lodash@4.17.21' } },
  )
  assert.equal(calls, 1)

  const warnPlugin = createOpencodeSecurityPlugin({
    scanner: {
      scan: async () => [
        {
          level: 'warn',
          package: 'lodash',
          description: 'Warning only.',
        },
      ],
    },
  })

  await warnPlugin['tool.execute.before'](
    { tool: 'bash' },
    { args: { command: 'npm install lodash@4.17.21' } },
  )
})

test('createOpencodeSecurityPlugin ignores non-bash tools and non-pinned commands', async () => {
  let called = false
  const plugin = createOpencodeSecurityPlugin({
    scanner: {
      scan: async () => {
        called = true
        return []
      },
    },
  })

  await plugin['tool.execute.before'](
    { tool: 'read' },
    { args: { command: 'npm install evil-pkg@1.0.0' } },
  )
  await plugin['tool.execute.before'](
    { tool: 'bash' },
    { args: { command: 'npm test && npm install lodash' } },
  )
  await plugin['tool.execute.before']({ tool: 'bash' }, undefined)
  await plugin['tool.execute.before'](undefined, undefined)
  assert.equal(called, false)

  const nonArrayPlugin = createOpencodeSecurityPlugin({
    scanner: {
      scan: async () => null,
    },
  })
  await nonArrayPlugin['tool.execute.before'](
    { tool: 'bash' },
    { args: { command: 'npm install lodash@4.17.21' } },
  )
})

test('VowenSecurityPlugin returns an initialized OpenCode plugin', async () => {
  const plugin = await VowenSecurityPlugin()
  assert.equal(typeof plugin['tool.execute.before'], 'function')
})

test('splitShellSegments uses explicit LEXER_STATE transitions for quotes, escapes, and separators', () => {
  assert.equal(Object.isFrozen(LEXER_STATE), true)
  assert.deepEqual(LEXER_STATE, {
    NORMAL: 'normal',
    ESCAPE: 'escape',
    SINGLE_QUOTE: 'single_quote',
    DOUBLE_QUOTE: 'double_quote',
    DOUBLE_QUOTE_ESCAPE: 'double_quote_escape',
  })

  assert.deepEqual(splitShellSegments('npm "" \'\' "lo"dash@4.17.21'), [
    ['npm', '', '', 'lodash@4.17.21'],
  ])
  assert.deepEqual(splitShellSegments('npm\\ install lodash\\;1.0.0'), [
    ['npm install', 'lodash;1.0.0'],
  ])
  assert.deepEqual(
    splitShellSegments('npm \'a;b|c&d\ne\\f\' "x;y|z&w\n\\"q\\\\"'),
    [['npm', 'a;b|c&d\ne\\f', 'x;y|z&w\n"q\\']],
  )
  assert.deepEqual(splitShellSegments('npm install "foo\\'), [
    ['npm', 'install', 'foo\\'],
  ])
  assert.deepEqual(splitShellSegments('npm install lodash@4.17.21\\'), [
    ['npm', 'install', 'lodash@4.17.21\\'],
  ])
  assert.deepEqual(splitShellSegments('\\'), [['\\']])
  assert.deepEqual(splitShellSegments('a || b && c ; d\ne'), [
    ['a'],
    ['b'],
    ['c'],
    ['d'],
    ['e'],
  ])
  assert.deepEqual(splitShellSegments('   ; && || \n  '), [])
  assert.deepEqual(splitShellSegments('npm \\\ninstall'), [
    ['npm', '\ninstall'],
  ])
  assert.deepEqual(
    extractInstallPackages(
      'npm "in"stall "lo"dash@4.17.21 && pnpm add \'zod@3.24.1',
    ),
    [
      { name: 'lodash', version: '4.17.21' },
      { name: 'zod', version: '3.24.1' },
    ],
  )
})
