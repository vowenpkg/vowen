export const colors = {
  background: '#0c171e',
  text: '#eff3fa',
  muted: '#bdcbd6',
  blue: '#4285f4',
  yellow: '#fbbc05',
  green: '#34a853',
  red: '#ea4335',
  gray: '#9aa0a6',
  purple: '#c4b5fd',
}
export const groups = [
  {
    name: 'Editor settings',
    ids: ['settings/editorconfig'],
    hint: 'Consistent indentation and line endings.',
  },
  {
    name: 'Lint & format',
    ids: ['settings/quality'],
    hint: 'Formatting and lint rules for JavaScript and TypeScript.',
  },
  {
    name: 'Check runner',
    ids: ['hook/check'],
    hint: 'Run repository checks through a shared hook.',
  },
  {
    name: 'GitHub Actions',
    ids: ['action/check', 'action/debug'],
    hint: 'Run checks in GitHub Actions.',
  },
  {
    name: 'C++ settings',
    ids: ['settings/clang-format', 'settings/clang-tidy'],
    hint: 'Formatting and checks for C++.',
  },
  {
    name: 'Rust settings',
    ids: ['settings/rustfmt', 'settings/clippy'],
    hint: 'Formatting and lint rules for Rust.',
  },
  {
    name: 'Go settings',
    ids: ['settings/golangci'],
    hint: 'Lint rules for Go.',
  },
  {
    name: 'Vowen Mono Masked font',
    ids: ['font/vowen-mono-masked'],
    hint: 'Install the SIL OFL Vowen Mono Masked terminal font that visually masks API keys and secrets.',
  },
]
export const agents = ['skip', 'codex', 'claude', 'copilot', 'cursor', 'gemini']
export function initialSelection(current: string[]) {
  return groups.map(group => group.ids.every(id => current.includes(id)))
}
export function setupSelection(
  selected: boolean[],
  agentIndex: number,
  snapshot: boolean,
  githubCoverage: boolean,
) {
  const ids = groups.flatMap((group, index) =>
    selected[index] ? group.ids : [],
  )
  if (githubCoverage) {
    ids.push('coverage/github-code-quality')
  }
  return {
    ids,
    agent: agents[agentIndex] === 'skip' ? undefined : agents[agentIndex],
    snapshot: snapshot && ids.includes('hook/check'),
    githubCoverage,
  }
}
export function canUseVisual(
  input = process.stdin,
  output = process.stdout,
  env = process.env,
) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  return Boolean(
    input.isTTY &&
    output.isTTY &&
    env.TERM !== 'dumb' &&
    env.VOWEN_PLAIN !== '1' &&
    (output.columns ?? 80) >= 80 &&
    (output.rows ?? 24) >= 24 &&
    (major > 26 || (major === 26 && minor >= 4)),
  )
}

export type StatusKind =
  | 'enabled'
  | 'attention'
  | 'optional'
  | 'disabled'
  | 'error'
  | 'neutral'
export const statusColors: Record<StatusKind, string> = {
  enabled: colors.green,
  attention: colors.yellow,
  optional: colors.purple,
  disabled: colors.gray,
  error: colors.red,
  neutral: colors.blue,
}
export function rowStatus({
  installed = false,
  selected = false,
  optional = false,
  disabled,
  error,
}: {
  installed?: boolean
  selected?: boolean
  optional?: boolean
  disabled?: string
  error?: string
} = {}) {
  if (error) {
    return { kind: 'error' as const, label: 'Fix error', message: error }
  }
  if (disabled) {
    return { kind: 'disabled' as const, label: disabled, message: disabled }
  }
  if (installed) {
    return {
      kind: 'enabled' as const,
      label: 'Enabled',
      message: 'Settings are present. This does not verify agent activation.',
    }
  }
  if (selected) {
    return {
      kind: 'attention' as const,
      label: 'Needs setup',
      message: 'Included in your plan; apply setup to install it.',
    }
  }
  if (optional) {
    return {
      kind: 'optional' as const,
      label: 'Optional',
      message: 'Add this only if the repository needs it.',
    }
  }
  return {
    kind: 'neutral' as const,
    label: 'Available',
    message: 'Press Enter to include this in your setup plan.',
  }
}

export const statusBackgrounds: Record<StatusKind, string> = {
  enabled: '#13352b',
  attention: '#3c3219',
  optional: '#302740',
  disabled: '#292f35',
  error: '#402422',
  neutral: '#1b304a',
}
