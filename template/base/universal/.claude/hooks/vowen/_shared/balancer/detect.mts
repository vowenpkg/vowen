import { envAsBoolean } from '@fleet/lib-stable/env/boolean'

/**
 * Whether the balancer routing setup is switched on for this session.
 *
 * Routing is opt-in: a truthy `AI_BALANCER_ENABLED` turns it on. Absent or `0`
 * loads the repo's claude.ai connectors. Both writers (model-fallback,
 * ai-balancer-proxy-start) read this one value, so they cannot disagree.
 */
export function isAiBalancerEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env['AI_BALANCER_LAUNCH_MODE'] === 'direct') {
    return false
  }
  if (env['AI_BALANCER_LAUNCH_MODE'] === 'balanced') {
    return true
  }
  return envAsBoolean(env['AI_BALANCER_ENABLED'])
}
