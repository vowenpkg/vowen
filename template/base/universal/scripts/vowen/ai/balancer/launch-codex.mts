import { isBalancerUrl } from './launch-settings.mts'
import {
  LAUNCH_CONTEXT_TOKENS,
  LAUNCH_MODEL,
  LAUNCH_OUTPUT_TOKENS,
} from './launch-model.mts'

const PROVIDER_NAME = 'socket-balancer'
const ROUTING_FLAGS = new Set([
  '--local-provider',
  '--model',
  '--oss',
  '--remote',
  '--remote-auth-token',
  '--remote-auth-token-env',
  '--search',
  '-m',
])

function validateCodexOverride(override: string): void {
  const separator = override.indexOf('=')
  const key = override.slice(0, separator).trim()
  // Only bare TOML key segments are accepted, separated by literal dots.
  if (separator < 1 || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u.test(key)) {
    throw new Error(
      'Balanced Codex config overrides require unquoted bare dotted keys.',
    )
  }
  const root = key.split('.')[0]!
  if (root === 'model' || root.startsWith('model_') || root === 'web_search') {
    throw new Error(
      'Codex provider configuration conflicts with balanced routing.',
    )
  }
}

export function codexLaunch(
  env: NodeJS.ProcessEnv,
  mode: 'balanced' | 'direct',
  args: readonly string[],
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (isBalancerUrl(env['OPENAI_BASE_URL'])) {
    delete env['OPENAI_BASE_URL']
  }
  delete env['AI_BALANCER_API_KEY']
  if (mode === 'direct') {
    return { command: 'codex', args: [...args], env }
  }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    const flag = argument.split('=')[0]!
    if (
      ROUTING_FLAGS.has(flag) ||
      (argument.startsWith('-m') && !argument.startsWith('--'))
    ) {
      throw new Error(
        'Codex model or server overrides conflict with balanced routing.',
      )
    }
    const override =
      argument === '--config' || argument === '-c'
        ? args[index + 1]
        : argument.startsWith('--config=')
          ? argument.slice('--config='.length)
          : argument.startsWith('-c') && !argument.startsWith('--')
            ? argument.slice(2)
            : undefined
    if (override !== undefined) {
      validateCodexOverride(override)
    }
  }
  env['AI_BALANCER_API_KEY'] = 'ai-balancer'
  const provider =
    '{name="AI balancer",base_url="http://localhost:7778/v1",wire_api="responses",env_key="AI_BALANCER_API_KEY",requires_openai_auth=false,supports_websockets=false}'
  return {
    command: 'codex',
    args: [
      '-c',
      `model_provider="${PROVIDER_NAME}"`,
      '-c',
      `model="${LAUNCH_MODEL}"`,
      '-c',
      `model_context_window=${LAUNCH_CONTEXT_TOKENS}`,
      '-c',
      `model_auto_compact_token_limit=${LAUNCH_CONTEXT_TOKENS - 2 * LAUNCH_OUTPUT_TOKENS}`,
      '-c',
      `model_providers.${PROVIDER_NAME}=${provider}`,
      '-c',
      'web_search="disabled"',
      '-c',
      'model_reasoning_effort="none"',
      '-c',
      'model_reasoning_summary="none"',
      ...args,
    ],
    env,
  }
}
