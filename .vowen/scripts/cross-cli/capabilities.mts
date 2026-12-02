export const ADAPTER_EVENTS = [
  'PostToolUse',
  'PreToolUse',
  'SessionStart',
  'Stop',
  'UserPromptSubmit',
] as const

export type AdapterEvent = (typeof ADAPTER_EVENTS)[number]

export interface AdapterCapability {
  readonly enforcement: 'advisory' | 'blocking'
  readonly event: AdapterEvent
  readonly support: 'released-source' | 'unsupported'
}

export const CODEX_CAPABILITIES: readonly AdapterCapability[] = [
  { enforcement: 'advisory', event: 'PostToolUse', support: 'released-source' },
  { enforcement: 'blocking', event: 'PreToolUse', support: 'released-source' },
  {
    enforcement: 'advisory',
    event: 'SessionStart',
    support: 'released-source',
  },
  { enforcement: 'blocking', event: 'Stop', support: 'released-source' },
  {
    enforcement: 'blocking',
    event: 'UserPromptSubmit',
    support: 'released-source',
  },
]

export const OPENCODE_CAPABILITIES: readonly AdapterCapability[] = [
  { enforcement: 'advisory', event: 'PostToolUse', support: 'released-source' },
  { enforcement: 'blocking', event: 'PreToolUse', support: 'released-source' },
  {
    enforcement: 'advisory',
    event: 'SessionStart',
    support: 'released-source',
  },
  { enforcement: 'advisory', event: 'Stop', support: 'unsupported' },
  {
    enforcement: 'advisory',
    event: 'UserPromptSubmit',
    support: 'released-source',
  },
]

export function isAdapterEvent(value: unknown): value is AdapterEvent {
  return (
    typeof value === 'string' &&
    (ADAPTER_EVENTS as readonly string[]).includes(value)
  )
}
