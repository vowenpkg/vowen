import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  cleanClaudeRouting,
  cleanOpenCodeRouting,
  isBalancerHelper,
  isBalancerUrl,
  ownedOpenCodeProviders,
  parseLaunchJson,
  readLaunchSettings,
  repairLaunchSettings,
  settingsObject,
  writeLaunchSettings,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/settings.mts'

test('settingsObject returns plain objects and falls back to empty object', () => {
  const plain = { a: 1 }
  assert.equal(settingsObject(plain), plain)
  assert.deepEqual(settingsObject(null), {})
  assert.deepEqual(settingsObject(undefined), {})
  assert.deepEqual(settingsObject('str'), {})
  assert.deepEqual(settingsObject(42), {})
  assert.deepEqual(settingsObject(['a']), {})
})

test('isBalancerUrl recognizes local port 7778 HTTP URLs without credentials', () => {
  assert.equal(isBalancerUrl('http://localhost:7778'), true)
  assert.equal(isBalancerUrl('http://localhost:7778/v1'), true)
  assert.equal(isBalancerUrl('http://127.0.0.1:7778/v1'), true)
  assert.equal(isBalancerUrl('http://[::1]:7778/v1'), true)

  assert.equal(isBalancerUrl(undefined), false)
  assert.equal(isBalancerUrl(7778), false)
  assert.equal(isBalancerUrl('not-a-url'), false)
  assert.equal(isBalancerUrl('https://localhost:7778/v1'), false)
  assert.equal(isBalancerUrl('http://example.com:7778/v1'), false)
  assert.equal(isBalancerUrl('http://localhost:7779/v1'), false)
  assert.equal(isBalancerUrl('http://localhost/v1'), false)
  assert.equal(isBalancerUrl('http://user@localhost:7778/v1'), false)
  assert.equal(isBalancerUrl('http://user:pass@localhost:7778/v1'), false)
})

test('isBalancerHelper matches the anthropic key command script path', () => {
  assert.equal(
    isBalancerHelper(
      'node scripts/vowen/ai/balancer/anthropic-key-command.mts',
    ),
    true,
  )
  assert.equal(isBalancerHelper('node other-script.mts'), false)
  assert.equal(isBalancerHelper(null), false)
})

test('cleanClaudeRouting strips balancer routing, owned Fireworks routing, and managed aliases', () => {
  const managed = new Set([
    'accounts/fireworks/models/deepseek-v3',
    'hf:zai-org/GLM-4.7',
    'claude-sonnet-4-5',
    'sonnet',
    'user-custom-model',
  ])

  const cleaned = cleanClaudeRouting(
    {
      apiKeyHelper: 'node scripts/vowen/ai/balancer/anthropic-key-command.mts',
      model: 'accounts/fireworks/models/deepseek-v3',
      modelPicker: {
        default: 'keep',
        options: [
          {
            model: 'accounts/fireworks/models/deepseek-v3',
            description: 'Managed Fireworks',
          },
          {
            model: 'other-user-model',
            description: 'User choice',
          },
        ],
      },
      env: {
        AI_BALANCER_PRIMARY_PROVIDER: 'fireworks-ai',
        ANTHROPIC_API_KEY: 'ai-balancer',
        ANTHROPIC_AUTH_TOKEN: 'ai-balancer',
        ANTHROPIC_BASE_URL: 'http://localhost:7778/v1',
        ANTHROPIC_CUSTOM_HEADERS: 'X-Fireworks-Api-Key: secret',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'accounts/fireworks/models/deepseek-v3',
        ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'DeepSeek',
        ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION: 'Fireworks',
        CLAUDE_CODE_SUBAGENT_MODEL: 'hf:zai-org/GLM-4.7',
        CLAUDE_CODE_SUBAGENT_MODEL_NAME: 'GLM',
        CLAUDE_CODE_SUBAGENT_MODEL_DESCRIPTION: 'Synthetic',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'unmanaged-model',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 123,
        UNRELATED_ENV: 'keep-me',
      },
    },
    { managedModels: managed },
  )

  assert.equal('apiKeyHelper' in cleaned, false)
  assert.equal('model' in cleaned, false)
  assert.deepEqual(cleaned['modelPicker'], {
    default: 'keep',
    options: [{ model: 'other-user-model', description: 'User choice' }],
  })
  assert.deepEqual(cleaned['env'], {
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'unmanaged-model',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 123,
    UNRELATED_ENV: 'keep-me',
  })
})

test('cleanClaudeRouting cleans owned fireconnect Fireworks URLs and keeps Claude model names', () => {
  const managed = new Set([
    'accounts/fireworks/models/glm-5',
    'claude-sonnet-4-5',
    'sonnet',
  ])

  const cleaned = cleanClaudeRouting(
    {
      apiKeyHelper: '/usr/local/bin/custom-helper',
      model: 'claude-sonnet-4-5',
      env: {
        ANTHROPIC_API_KEY: 'sk-real-user-key',
        ANTHROPIC_AUTH_TOKEN: 'real-token',
        ANTHROPIC_BASE_URL: 'https://api.fireworks.ai/inference',
        ANTHROPIC_CUSTOM_HEADERS:
          'X-Fireworks-Api-Key: fw_key\nHTTP-Referer: fireconnect/v1',
      },
    },
    { managedModels: managed },
  )

  assert.equal(cleaned['apiKeyHelper'], '/usr/local/bin/custom-helper')
  assert.equal(cleaned['model'], 'claude-sonnet-4-5')
  assert.deepEqual(cleaned['env'], {
    ANTHROPIC_API_KEY: 'sk-real-user-key',
    ANTHROPIC_AUTH_TOKEN: 'real-token',
  })
})

test('cleanClaudeRouting handles unowned settings selectively and omits env when absent', () => {
  const managed = new Set([
    'accounts/fireworks/models/deepseek-v3',
    'hf:zai-org/GLM-4.7',
  ])

  // Without env key and nothing added to env -> env stays absent.
  const minimal = cleanClaudeRouting({ theme: 'dark' })
  assert.deepEqual(minimal, { theme: 'dark' })
  assert.equal('env' in minimal, false)

  // Unowned settings: only entries tagged by balancer/Fireworks/Synthetic descriptions are stripped.
  const unowned = cleanClaudeRouting(
    {
      model: 'accounts/fireworks/models/deepseek-v3',
      modelPicker: {
        options: [
          {
            model: 'accounts/fireworks/models/deepseek-v3',
            description: 'Custom user note',
          },
          {
            model: 'hf:zai-org/GLM-4.7',
            description: 'Provided by Synthetic',
          },
        ],
      },
      env: {
        ANTHROPIC_BASE_URL: 'https://api.fireworks.ai/inference',
        ANTHROPIC_CUSTOM_HEADERS: 'X-Custom: 1',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'accounts/fireworks/models/deepseek-v3',
        ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION: 'User custom',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'hf:zai-org/GLM-4.7',
        ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'GLM',
        ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION: 'ai-balancer fallback',
      },
    },
    { managedModels: managed },
  )

  assert.equal(unowned['model'], 'accounts/fireworks/models/deepseek-v3')
  assert.deepEqual(unowned['modelPicker'], {
    options: [
      {
        model: 'accounts/fireworks/models/deepseek-v3',
        description: 'Custom user note',
      },
    ],
  })
  assert.deepEqual(unowned['env'], {
    ANTHROPIC_BASE_URL: 'https://api.fireworks.ai/inference',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Custom: 1',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'accounts/fireworks/models/deepseek-v3',
    ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION: 'User custom',
  })
})

test('cleanOpenCodeRouting removes balancer providers, custom balancer URLs, and orphaned model refs', () => {
  const cleaned = cleanOpenCodeRouting(
    {
      model: 'socket-balancer/claude-sonnet-5',
      small_model: { providerID: 'ai-balancer', modelID: 'haiku' },
      provider: {
        'socket-balancer': {
          options: {
            baseURL: 'http://localhost:7778/v1',
            apiKey: 'ai-balancer',
          },
        },
        customOne: {
          options: {
            baseURL: 'http://127.0.0.1:7778/v1',
            apiKey: 'ai-balancer',
            timeout: 5000,
          },
        },
        keepMe: {
          options: { baseURL: 'https://api.anthropic.com', apiKey: 'real' },
        },
      },
      providers: {
        'ai-balancer': {
          settings: { baseURL: 'http://[::1]:7778/v1', apiKey: 'ai-balancer' },
        },
        customTwo: {
          settings: {
            baseURL: 'http://localhost:7778/v1',
            apiKey: 'user-key',
          },
        },
      },
    },
    { removedProviders: new Set(['pre-removed']) },
  )

  assert.equal('model' in cleaned, false)
  assert.equal('small_model' in cleaned, false)
  assert.deepEqual(cleaned['provider'], {
    customOne: { options: { timeout: 5000 } },
    keepMe: {
      options: { baseURL: 'https://api.anthropic.com', apiKey: 'real' },
    },
  })
  assert.deepEqual(cleaned['providers'], {
    customTwo: { settings: { apiKey: 'user-key' } },
  })
})

test('cleanOpenCodeRouting preserves non-removed model selections and removes externally removed providers', () => {
  const cleaned = cleanOpenCodeRouting(
    {
      model: 'anthropic/claude-sonnet-4-5',
      small_model: { providerID: 'legacy-balancer', modelID: 'fast' },
    },
    { removedProviders: new Set(['legacy-balancer']) },
  )

  assert.equal(cleaned['model'], 'anthropic/claude-sonnet-4-5')
  assert.equal('small_model' in cleaned, false)
})

test('ownedOpenCodeProviders detects merged balancer-owned providers across configs', () => {
  const owned = ownedOpenCodeProviders([
    {
      provider: {
        'socket-balancer': {
          options: { baseURL: 'http://localhost:7778/v1' },
        },
        other: {
          options: { baseURL: 'http://localhost:7778/v1' },
        },
      },
    },
    {
      providers: {
        'ai-balancer': {
          settings: { baseURL: 'http://127.0.0.1:7778/v1' },
        },
        'socket-balancer': {
          options: { apiKey: 'ai-balancer' },
        },
      },
    },
  ])

  assert.deepEqual([...owned].toSorted(), ['ai-balancer', 'socket-balancer'])
})

test('parseLaunchJson supports strict JSON and JSONC comments/trailing commas', () => {
  assert.deepEqual(parseLaunchJson('{"a": 1, "b": "x"}'), { a: 1, b: 'x' })

  assert.throws(() => parseLaunchJson('// comment\n{"a": 1}'), SyntaxError)
  assert.throws(() => parseLaunchJson('{bad json}'), SyntaxError)
  assert.throws(() => parseLaunchJson('null'), TypeError)
  assert.throws(() => parseLaunchJson('[1, 2]'), TypeError)
  assert.throws(() => parseLaunchJson('"string"'), TypeError)

  const jsonc = `{
    // line comment
    "url": "https://example.com//keep/*and*/\\"quoted, }\\"",
    /* block
       comment */
    "arr": [1, 2, ],
    "obj": { "ok": true, },
  }`
  assert.deepEqual(parseLaunchJson(jsonc, { comments: true }), {
    url: 'https://example.com//keep/*and*/"quoted, }"',
    arr: [1, 2],
    obj: { ok: true },
  })
})

test('readLaunchSettings, writeLaunchSettings, and repairLaunchSettings manage files safely', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-launch-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const missing = path.join(dir, 'missing.json')
  assert.deepEqual(readLaunchSettings(missing), {})

  const invalid = path.join(dir, 'invalid.json')
  writeFileSync(invalid, '[1, 2, 3]')
  assert.throws(
    () => readLaunchSettings(invalid),
    /Invalid settings at .*invalid\.json; expected a JSON object/,
  )

  const claudeDirty = path.join(dir, 'nested', 'claude-dirty.json')
  const claudeClean = path.join(dir, 'claude-clean.json')
  const opencodeFile1 = path.join(dir, 'opencode-1.jsonc')
  const opencodeFile2 = path.join(dir, 'opencode-2.json')
  const opencodeMissing = path.join(dir, 'opencode-missing.json')

  writeLaunchSettings(claudeDirty, {
    env: {
      ANTHROPIC_BASE_URL: 'http://localhost:7778/v1',
      ANTHROPIC_API_KEY: 'ai-balancer',
      KEEP: 'yes',
    },
  })
  writeLaunchSettings(claudeClean, { theme: 'light' })
  writeFileSync(
    opencodeFile1,
    `{
      // remove socket-balancer provider across opencode files
      "providers": {
        "socket-balancer": {
          "settings": { "baseURL": "http://localhost:7778/v1", "apiKey": "ai-balancer" }
        }
      },
    }`,
  )
  writeLaunchSettings(opencodeFile2, {
    model: 'socket-balancer/claude-sonnet-5',
  })

  assert.equal(existsSync(claudeDirty), true)
  const modified = repairLaunchSettings(
    [
      { path: claudeDirty, kind: 'claude' },
      { path: claudeClean, kind: 'claude' },
      { path: opencodeFile1, kind: 'opencode' },
      { path: opencodeFile2, kind: 'opencode' },
      { path: opencodeMissing, kind: 'opencode' },
    ],
    new Set(['claude-sonnet-5']),
  )

  assert.deepEqual(modified, [claudeDirty, opencodeFile1, opencodeFile2])
  assert.deepEqual(JSON.parse(readFileSync(claudeDirty, 'utf8')), {
    env: { KEEP: 'yes' },
  })
  assert.deepEqual(JSON.parse(readFileSync(opencodeFile1, 'utf8')), {
    providers: {},
  })
  assert.deepEqual(JSON.parse(readFileSync(opencodeFile2, 'utf8')), {})
})
