import assert from 'node:assert/strict'
import test from 'node:test'

import { codexLaunch } from '../../../../../../.vowen/scripts/ai/balancer/launch/codex.mts'
import {
  LAUNCH_CONTEXT_TOKENS,
  LAUNCH_MODEL,
  LAUNCH_OUTPUT_TOKENS,
} from '../../../../../../.vowen/scripts/ai/balancer/launch/model.mts'

test('codexLaunch in direct mode strips balancer env and forwards args', () => {
  const env: NodeJS.ProcessEnv = {
    AI_BALANCER_API_KEY: 'stale-key',
    OPENAI_BASE_URL: 'http://localhost:7778/v1',
    PATH: '/usr/bin',
  }
  const result = codexLaunch(env, 'direct', ['--model', 'o3', 'exec'])

  assert.equal(result.command, 'codex')
  assert.deepEqual(result.args, ['--model', 'o3', 'exec'])
  assert.equal('OPENAI_BASE_URL' in result.env, false)
  assert.equal('AI_BALANCER_API_KEY' in result.env, false)
  assert.equal(result.env['PATH'], '/usr/bin')
})

test('codexLaunch in direct mode preserves non-balancer OPENAI_BASE_URL', () => {
  const env: NodeJS.ProcessEnv = {
    AI_BALANCER_API_KEY: 'old',
    OPENAI_BASE_URL: 'https://api.openai.com/v1',
  }
  const result = codexLaunch(env, 'direct', [])

  assert.equal(result.env['OPENAI_BASE_URL'], 'https://api.openai.com/v1')
  assert.equal('AI_BALANCER_API_KEY' in result.env, false)
})

test('codexLaunch in balanced mode injects provider config and allows safe overrides', () => {
  const env: NodeJS.ProcessEnv = {
    OPENAI_BASE_URL: 'http://127.0.0.1:7778/v1',
  }
  const result = codexLaunch(env, 'balanced', [
    '-c',
    'approval_policy="never"',
    '--config',
    'tui.notifications=false',
    '--config=sandbox_mode="read-only"',
    '-cprofile.name="fast"',
    'exec',
  ])

  assert.equal(result.command, 'codex')
  assert.equal(result.env['AI_BALANCER_API_KEY'], 'ai-balancer')
  assert.equal('OPENAI_BASE_URL' in result.env, false)
  const compactLimit = LAUNCH_CONTEXT_TOKENS - 2 * LAUNCH_OUTPUT_TOKENS
  assert.deepEqual(result.args, [
    '-c',
    'model_provider="socket-balancer"',
    '-c',
    `model="${LAUNCH_MODEL}"`,
    '-c',
    `model_context_window=${LAUNCH_CONTEXT_TOKENS}`,
    '-c',
    `model_auto_compact_token_limit=${compactLimit}`,
    '-c',
    'model_providers.socket-balancer={name="AI balancer",base_url="http://localhost:7778/v1",wire_api="responses",env_key="AI_BALANCER_API_KEY",requires_openai_auth=false,supports_websockets=false}',
    '-c',
    'web_search="disabled"',
    '-c',
    'model_reasoning_effort="none"',
    '-c',
    'model_reasoning_summary="none"',
    '-c',
    'approval_policy="never"',
    '--config',
    'tui.notifications=false',
    '--config=sandbox_mode="read-only"',
    '-cprofile.name="fast"',
    'exec',
  ])
})

test('codexLaunch in balanced mode handles trailing -c with no value', () => {
  const result = codexLaunch({}, 'balanced', ['--full-auto', '-c'])
  assert.equal(result.args.at(-2), '--full-auto')
  assert.equal(result.args.at(-1), '-c')
})

test('codexLaunch in balanced mode rejects routing flags', () => {
  const conflictingArgs: ReadonlyArray<readonly string[]> = [
    ['--local-provider', 'ollama'],
    ['--model', 'gpt-5'],
    ['--model=gpt-5'],
    ['--oss'],
    ['--remote', 'http://example.com'],
    ['--remote-auth-token', 'tok'],
    ['--remote-auth-token-env', 'TOK_ENV'],
    ['--search'],
    ['-m', 'gpt-5'],
    ['-mgpt-5'],
  ]

  for (const args of conflictingArgs) {
    assert.throws(
      () => codexLaunch({}, 'balanced', args),
      /Codex model or server overrides conflict with balanced routing\./,
    )
  }
})

test('codexLaunch in balanced mode rejects malformed or conflicting config overrides', () => {
  const malformedOverrides = [
    'no_equals_sign',
    '=value',
    '"quoted.key"=1',
    'bad..key=1',
    'space key=1',
    'a.b.=1',
  ]
  for (const override of malformedOverrides) {
    assert.throws(
      () => codexLaunch({}, 'balanced', ['--config', override]),
      /Balanced Codex config overrides require unquoted bare dotted keys\./,
    )
  }

  const conflictingOverrides = [
    'model="gpt-5"',
    'model.sub="x"',
    'model_provider="openai"',
    'model_providers.openai.base_url="https://api.openai.com"',
    'web_search="live"',
  ]
  for (const override of conflictingOverrides) {
    assert.throws(
      () => codexLaunch({}, 'balanced', ['-c', override]),
      /Codex provider configuration conflicts with balanced routing\./,
    )
  }
})
