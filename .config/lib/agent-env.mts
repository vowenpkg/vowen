export function isAgentEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env['CLAUDECODE'] ||
    env['CLAUDE_CODE_ENTRYPOINT'] ||
    env['CURSOR_AGENT'] ||
    env['CODEX_CLI'] ||
    env['GITHUB_COPILOT'],
  )
}
