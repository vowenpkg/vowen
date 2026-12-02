export const PROVIDER_COPILOT = 'github-copilot' as const
export const COPILOT_CHAT_PATH = '/chat/completions'
export const COPILOT_MODEL_ENV = 'AI_BALANCER_COPILOT_MODEL'
export const COPILOT_PAID_ENV = 'AI_BALANCER_COPILOT_PAID'

export function copilotModelForRequest(
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env[COPILOT_MODEL_ENV]?.trim()
  if (override) {
    return override.replace(/^github-copilot\//, '')
  }
  if (model.startsWith('github-copilot/')) {
    return model.slice('github-copilot/'.length)
  }
  if (model.startsWith('claude-')) {
    return 'gpt-4.1'
  }
  return model
}
