import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

import {
  LAUNCH_CONTEXT_TOKENS,
  LAUNCH_MODEL,
  LAUNCH_OUTPUT_TOKENS,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/model.mts'
import {
  assertOpenCodeRouteSettings,
  openCodeLaunch,
  openCodeLaunchOverlay,
  prepareOpenCodeV1LaunchCatalog,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/opencode.mts'

test('assertOpenCodeRouteSettings validates enabled, disabled, and experimental policies', () => {
  assert.doesNotThrow(() =>
    assertOpenCodeRouteSettings([
      {},
      {
        enabled_providers: ['anthropic', 'socket-balancer'],
        disabled_providers: ['openai'],
        experimental: {
          policies: [
            { action: 'provider.use', resource: 'socket-*', effect: 'deny' },
            {
              action: 'provider.use',
              resource: 'socket-balance?',
              effect: 'allow',
            },
            { action: 'other.action', resource: '*', effect: 'deny' },
            { action: 'provider.use', resource: 123, effect: 'deny' },
          ],
        },
      },
    ]),
  )

  assert.throws(
    () => assertOpenCodeRouteSettings([{ enabled_providers: ['anthropic'] }]),
    /OpenCode provider restrictions may exclude socket-balancer/,
  )

  assert.throws(
    () =>
      assertOpenCodeRouteSettings([
        { disabled_providers: ['socket-balancer'] },
      ]),
    /OpenCode provider restrictions may exclude socket-balancer/,
  )

  assert.throws(
    () =>
      assertOpenCodeRouteSettings([
        {
          experimental: {
            policies: [
              { action: 'provider.use', resource: '*', effect: 'allow' },
              {
                action: 'provider.use',
                resource: 'socket-b*r',
                effect: 'deny',
              },
            ],
          },
        },
      ]),
    /OpenCode provider restrictions may exclude socket-balancer/,
  )
})

test('openCodeLaunchOverlay builds v1 and v2 overlays for balanced and direct modes', () => {
  const v2Balanced = JSON.parse(
    openCodeLaunchOverlay(
      `{
        // existing config
        "providers": {
          "socket-balancer": { "settings": { "baseURL": "http://localhost:7778/v1" } },
          "openai": { "models": { "gpt-5": {} } },
        },
      }`,
      'balanced',
      'test-key',
    ),
  ) as Record<string, unknown>

  assert.equal(v2Balanced['model'], `socket-balancer/${LAUNCH_MODEL}`)
  assert.deepEqual(
    (v2Balanced['providers'] as Record<string, unknown>)['socket-balancer'],
    {
      name: 'AI balancer',
      canonical: 'anthropic',
      package: '@opencode/ai/providers/anthropic',
      settings: { baseURL: 'http://localhost:7778/v1', apiKey: 'test-key' },
      models: {
        [LAUNCH_MODEL]: {
          name: 'Sonnet via AI balancer',
          limit: {
            context: LAUNCH_CONTEXT_TOKENS,
            output: LAUNCH_OUTPUT_TOKENS,
          },
        },
      },
    },
  )

  const v1Balanced = JSON.parse(
    openCodeLaunchOverlay(undefined, 'balanced', 'v1-key', {
      major: 1,
      settings: [],
    }),
  ) as Record<string, unknown>

  assert.equal(v1Balanced['model'], `socket-balancer/${LAUNCH_MODEL}`)
  assert.deepEqual(
    (v1Balanced['provider'] as Record<string, unknown>)['socket-balancer'],
    {
      name: 'AI balancer',
      npm: '@ai-sdk/anthropic',
      options: { baseURL: 'http://localhost:7778/v1', apiKey: 'v1-key' },
      models: {
        [LAUNCH_MODEL]: {
          name: 'Sonnet via AI balancer',
          limit: {
            context: LAUNCH_CONTEXT_TOKENS,
            output: LAUNCH_OUTPUT_TOKENS,
          },
          modalities: { input: ['text', 'image'], output: ['text'] },
        },
      },
    },
  )

  const direct = JSON.parse(
    openCodeLaunchOverlay(
      JSON.stringify({
        model: 'socket-balancer/claude-sonnet-5',
        providers: {
          'socket-balancer': {
            settings: { baseURL: 'http://localhost:7778/v1' },
          },
        },
      }),
      'direct',
      'ignored',
      { major: 2, removedProviders: new Set(['socket-balancer']) },
    ),
  ) as Record<string, unknown>

  assert.equal('model' in direct, false)
  assert.deepEqual(direct['providers'], {})
})

test('openCodeLaunch validates conflicting flags and configures env and args', () => {
  for (const args of [
    ['attach', 'http://localhost:4096'],
    ['--attach', 'http://localhost:4096'],
    ['--attach=http://localhost:4096'],
    ['--config', 'opencode.json'],
    ['--config=opencode.json'],
    ['--server'],
    ['--standalone'],
  ]) {
    assert.throws(
      () =>
        openCodeLaunch({}, 2, 'direct', args, {
          apiKey: 'k',
          removedProviders: new Set(),
        }),
      /A server or config override conflicts with the launch route\./,
    )
  }

  for (const args of [
    ['--model', 'anthropic/claude'],
    ['--model=anthropic/claude'],
    ['-m', 'anthropic/claude'],
    ['-manthropic/claude'],
  ]) {
    assert.throws(
      () =>
        openCodeLaunch({}, 2, 'balanced', args, {
          apiKey: 'k',
          removedProviders: new Set(),
        }),
      /OpenCode model overrides can select a different provider\./,
    )
  }

  assert.throws(
    () =>
      openCodeLaunch({}, 2, 'balanced', [], {
        apiKey: 'k',
        removedProviders: new Set(),
        settings: [{ disabled_providers: ['socket-balancer'] }],
      }),
    /OpenCode provider restrictions may exclude socket-balancer/,
  )

  const v2Result = openCodeLaunch(
    { OPENCODE_CONFIG_CONTENT: '{"theme":"dark"}' },
    2,
    'balanced',
    ['run', 'hello'],
    { apiKey: 'secret', removedProviders: new Set() },
  )
  assert.equal(v2Result.command, 'opencode')
  assert.deepEqual(v2Result.args, ['--standalone', 'run', 'hello'])
  const v2Config = JSON.parse(
    v2Result.env['OPENCODE_CONFIG_CONTENT']!,
  ) as Record<string, unknown>
  assert.equal(v2Config['theme'], 'dark')
  assert.equal(v2Config['model'], `socket-balancer/${LAUNCH_MODEL}`)

  const v1Direct = openCodeLaunch(
    {},
    1,
    'direct',
    ['--model', 'anthropic/claude-sonnet-4-5'],
    {
      apiKey: 'secret',
      removedProviders: new Set(),
      settings: [{ disabled_providers: ['socket-balancer'] }],
    },
  )
  assert.equal(v1Direct.command, 'opencode')
  assert.deepEqual(v1Direct.args, ['--model', 'anthropic/claude-sonnet-4-5'])
})

test('prepareOpenCodeV1LaunchCatalog validates env paths, copies filtered catalog, and cleans up', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-cat-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  await assert.rejects(
    () =>
      prepareOpenCodeV1LaunchCatalog(
        { OPENCODE_MODELS_URL: 'https://custom.example/models.json' },
        { home: root, repoRoot: root },
      ),
    /OpenCode custom catalog needs an explicit path\./,
  )

  const homeDir = path.join(root, 'home')
  await assert.rejects(
    () =>
      prepareOpenCodeV1LaunchCatalog(
        { OPENCODE_MODELS_URL: 'https://models.opencode.ai' },
        { home: homeDir, repoRoot: root },
      ),
    /OpenCode model metadata is missing\./,
  )

  const xdgCache = path.join(root, 'xdg-cache')
  const cachedDir = path.join(xdgCache, 'opencode')
  mkdirSync(cachedDir, { recursive: true })
  const cachedFile = path.join(cachedDir, 'models.json')
  writeFileSync(
    cachedFile,
    JSON.stringify({
      anthropic: {
        id: 'anthropic',
        name: 'Anthropic',
        models: {
          'claude-sonnet-4-5': {
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
          },
        },
      },
    }),
  )

  const xdgEnv: NodeJS.ProcessEnv = { XDG_CACHE_HOME: xdgCache }
  const cleanup = await prepareOpenCodeV1LaunchCatalog(xdgEnv, {
    home: homeDir,
    repoRoot: root,
  })
  const scratchTarget = xdgEnv['OPENCODE_MODELS_PATH']!
  assert.equal(xdgEnv['OPENCODE_DISABLE_MODELS_FETCH'], '1')
  assert.equal(existsSync(scratchTarget), true)
  const scratchDir = path.dirname(scratchTarget)
  await cleanup()
  assert.equal(existsSync(scratchDir), false)

  // Invalid catalog triggers non-ENOENT rethrow.
  const badCatalog = path.join(root, 'bad-models.json')
  writeFileSync(badCatalog, '{not valid json')
  await assert.rejects(
    () =>
      prepareOpenCodeV1LaunchCatalog(
        { OPENCODE_MODELS_PATH: 'bad-models.json' },
        { home: homeDir, repoRoot: root },
      ),
    /OpenCode catalog rejected\./,
  )

  // Write failure inside scratch dir cleans up scratch dir before rethrowing.
  const writeMock = mock.method(fs, 'writeFile', async () => {
    throw new Error('disk full')
  })
  t.after(() => writeMock.mock.restore())
  await assert.rejects(
    () =>
      prepareOpenCodeV1LaunchCatalog(
        { OPENCODE_MODELS_PATH: cachedFile },
        { home: homeDir, repoRoot: root },
      ),
    /disk full/,
  )
})
