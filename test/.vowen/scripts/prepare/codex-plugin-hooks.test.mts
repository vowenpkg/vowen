import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import { healCodexPluginHooks } from '../../../../.vowen/scripts/prepare/codex-plugin-hooks.mts'

function createTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-plugin-hooks-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function createPluginHooksDir(
  codexHome: string,
  version = '1.0.0',
): { hooksDir: string; pluginRoot: string } {
  const pluginRoot = path.join(codexHome, 'plugins', 'cache', 'vowen', 'codex')
  const hooksDir = path.join(pluginRoot, version, 'hooks')
  mkdirSync(hooksDir, { recursive: true })
  return { hooksDir, pluginRoot }
}

test('healCodexPluginHooks returns 0 when codexHome or plugin tree is missing or non-directory', t => {
  const tmp = createTempDir(t)

  assert.equal(healCodexPluginHooks(path.join(tmp, 'missing')), 0)

  const partialHome = path.join(tmp, 'partial')
  mkdirSync(path.join(partialHome, 'plugins', 'cache'), { recursive: true })
  assert.equal(healCodexPluginHooks(partialHome), 0)

  const fileHome = path.join(tmp, 'file-home')
  mkdirSync(path.join(fileHome, 'plugins'), { recursive: true })
  writeFileSync(path.join(fileHome, 'plugins', 'cache'), 'not-a-dir\n')
  assert.equal(healCodexPluginHooks(fileHome), 0)
})

test('healCodexPluginHooks refuses to traverse symlinked cache directories', t => {
  const tmp = createTempDir(t)
  const realTarget = path.join(tmp, 'real-target')
  const { hooksDir } = createPluginHooksDir(realTarget)
  writeFileSync(
    path.join(hooksDir, 'hooks.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 5 }] }] },
    }),
  )

  const codexHome = path.join(tmp, 'codex-home')
  mkdirSync(path.join(codexHome, 'plugins'), { recursive: true })
  symlinkSync(
    path.join(realTarget, 'plugins', 'cache'),
    path.join(codexHome, 'plugins', 'cache'),
  )

  assert.equal(healCodexPluginHooks(codexHome), 0)
})

test('healCodexPluginHooks skips non-directory versions, symlinked versions, and invalid hook targets', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')
  const { hooksDir: validVersionHooksDir, pluginRoot } = createPluginHooksDir(
    codexHome,
    'v1',
  )
  // Remove hooks dir from v1 to test missing hooks directory.
  rmSync(validVersionHooksDir, { recursive: true, force: true })

  // Non-directory entry under pluginRoot.
  writeFileSync(path.join(pluginRoot, 'README.md'), 'ignore\n')

  // Symlinked version directory under pluginRoot.
  const externalVersion = path.join(tmp, 'external-version')
  mkdirSync(path.join(externalVersion, 'hooks'), { recursive: true })
  writeFileSync(
    path.join(externalVersion, 'hooks', 'hooks.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 5 }] }] },
    }),
  )
  symlinkSync(externalVersion, path.join(pluginRoot, 'v-link'))

  // hooks is a file rather than a directory.
  mkdirSync(path.join(pluginRoot, 'v2'), { recursive: true })
  writeFileSync(path.join(pluginRoot, 'v2', 'hooks'), 'not-a-dir')

  // hooks.json is a directory rather than a file.
  mkdirSync(path.join(pluginRoot, 'v3', 'hooks', 'hooks.json'), {
    recursive: true,
  })

  // hooks.json is a symlink to a real file.
  const { hooksDir: symlinkHooksDir } = createPluginHooksDir(codexHome, 'v4')
  const realHooksFile = path.join(tmp, 'real-hooks.json')
  writeFileSync(
    realHooksFile,
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 5 }] }] },
    }),
  )
  symlinkSync(realHooksFile, path.join(symlinkHooksDir, 'hooks.json'))

  assert.equal(healCodexPluginHooks(codexHome), 0)
})

test('healCodexPluginHooks repairs SessionEnd command timeouts > 3 and preserves other fields and mode', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')
  const { hooksDir: hooksDirV1 } = createPluginHooksDir(codexHome, '1.0.0')
  const { hooksDir: hooksDirV2 } = createPluginHooksDir(codexHome, '2.0.0')

  const v1File = path.join(hooksDirV1, 'hooks.json')
  writeFileSync(
    v1File,
    JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ type: 'command', timeout: 12 }] }],
        SessionEnd: [
          'not-a-group-object',
          { hooks: 'not-an-array' },
          {
            hooks: [
              null,
              { type: 'prompt', timeout: 10 },
              { type: 'command', timeout: '5' },
              { type: 'command', timeout: 3 },
              { type: 'command', timeout: 5 },
              { type: 'command', timeout: 9 },
            ],
          },
        ],
      },
      meta: { keep: true },
    }),
    { mode: 0o640 },
  )
  chmodSync(v1File, 0o640)

  const v2File = path.join(hooksDirV2, 'hooks.json')
  writeFileSync(
    v2File,
    JSON.stringify({
      hooks: {
        SessionEnd: [{ hooks: [{ type: 'command', timeout: 4 }] }],
      },
    }),
  )

  assert.equal(healCodexPluginHooks(codexHome), 2)

  const updatedV1 = JSON.parse(readFileSync(v1File, 'utf8')) as {
    hooks: {
      PreToolUse: Array<{ hooks: Array<{ timeout: number }> }>
      SessionEnd: unknown[]
    }
    meta: { keep: boolean }
  }
  assert.deepEqual(updatedV1.meta, { keep: true })
  assert.equal(updatedV1.hooks.PreToolUse[0]?.hooks[0]?.timeout, 12)
  const repairedGroup = updatedV1.hooks.SessionEnd[2] as {
    hooks: unknown[]
  }
  assert.deepEqual(repairedGroup.hooks, [
    null,
    { type: 'prompt', timeout: 10 },
    { type: 'command', timeout: '5' },
    { type: 'command', timeout: 3 },
    { type: 'command', timeout: 3 },
    { type: 'command', timeout: 3 },
  ])
  assert.equal(lstatSync(v1File).mode & 0o777, 0o640)
  assert.deepEqual(readdirSync(hooksDirV1), ['hooks.json'])

  const updatedV2 = JSON.parse(readFileSync(v2File, 'utf8')) as {
    hooks: { SessionEnd: Array<{ hooks: Array<{ timeout: number }> }> }
  }
  assert.equal(updatedV2.hooks.SessionEnd[0]?.hooks[0]?.timeout, 3)
})

test('healCodexPluginHooks returns 0 when hooks.json has no SessionEnd timeouts needing repair', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')

  const payloads: unknown[] = [
    ['not', 'an', 'object'],
    { hooks: 'not-an-object' },
    { hooks: { SessionEnd: 'not-an-array' } },
    {
      hooks: {
        SessionEnd: [
          { hooks: [{ type: 'command', timeout: 3 }] },
          { hooks: [{ type: 'command', timeout: 1 }] },
        ],
      },
    },
  ]

  payloads.forEach((payload, index) => {
    const { hooksDir } = createPluginHooksDir(codexHome, `v${index}`)
    writeFileSync(path.join(hooksDir, 'hooks.json'), JSON.stringify(payload))
  })

  assert.equal(healCodexPluginHooks(codexHome), 0)
})

test('healCodexPluginHooks warns and skips invalid JSON without blocking other versions', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')
  const { hooksDir: badHooksDir } = createPluginHooksDir(codexHome, 'bad')
  const { hooksDir: goodHooksDir } = createPluginHooksDir(codexHome, 'good')

  writeFileSync(path.join(badHooksDir, 'hooks.json'), '{not valid json')
  writeFileSync(
    path.join(goodHooksDir, 'hooks.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 5 }] }] },
    }),
  )

  const warnMock = t.mock.method(getDefaultLogger(), 'warn', () => undefined)

  assert.equal(healCodexPluginHooks(codexHome), 1)
  assert.equal(warnMock.mock.callCount(), 1)
  assert.match(
    warnMock.mock.calls[0]?.arguments[0] ?? '',
    /prepare: Codex plugin hooks skipped at/,
  )
})

test('healCodexPluginHooks cleans up temporary path when write fails', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')
  const { hooksDir } = createPluginHooksDir(codexHome, 'readonly')
  writeFileSync(
    path.join(hooksDir, 'hooks.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 6 }] }] },
    }),
  )

  chmodSync(hooksDir, 0o555)
  try {
    const warnMock = t.mock.method(getDefaultLogger(), 'warn', () => undefined)

    assert.equal(healCodexPluginHooks(codexHome), 0)
    assert.equal(warnMock.mock.callCount(), 1)
    assert.deepEqual(readdirSync(hooksDir), ['hooks.json'])
  } finally {
    chmodSync(hooksDir, 0o755)
  }
})

test('healCodexPluginHooks swallows cleanup errors if temporary path is a symlink', t => {
  const tmp = createTempDir(t)
  const codexHome = path.join(tmp, 'codex-home')
  const { hooksDir } = createPluginHooksDir(codexHome, 'symlink-tmp')
  writeFileSync(
    path.join(hooksDir, 'hooks.json'),
    JSON.stringify({
      hooks: { SessionEnd: [{ hooks: [{ type: 'command', timeout: 6 }] }] },
    }),
  )

  const fixedUuid = '00000000-0000-4000-8000-000000000000'
  t.mock.method(crypto, 'randomUUID', () => fixedUuid)
  const dummyTarget = path.join(tmp, 'dummy-target')
  writeFileSync(dummyTarget, 'keep')
  symlinkSync(dummyTarget, path.join(hooksDir, `.hooks-${fixedUuid}.tmp`))

  const warnMock = t.mock.method(getDefaultLogger(), 'warn', () => undefined)

  assert.equal(healCodexPluginHooks(codexHome), 0)
  assert.equal(warnMock.mock.callCount(), 1)
})
