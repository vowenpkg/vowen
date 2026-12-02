export type SetupEvidence = {
  filesApplied: boolean
  agent?: string
  mcpConnected?: boolean
  hooksActive?: boolean
  checksPassed?: boolean
}

// File installation is not proof that an agent connected or executed a hook.
// Only positive runtime evidence earns a success label for those capabilities.
export function setupResults(evidence: SetupEvidence) {
  return [
    evidence.filesApplied ? '✓ Setup files installed' : '! Setup files pending',
    evidence.mcpConnected
      ? '✓ MCP connected'
      : 'Next: connect Vowen in your agent’s MCP settings and confirm its tools appear.',
    ...(evidence.agent
      ? [
          evidence.hooksActive
            ? '✓ Hooks active'
            : `Next: open ${evidence.agent} in this repository, approve its hooks, and confirm a hook runs.`,
        ]
      : []),
    evidence.checksPassed
      ? '✓ Checks passing'
      : 'Next: run the repository checks and resolve any failures.',
  ]
}
