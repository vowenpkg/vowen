import type { AdapterEvent } from './capabilities.mts'

export interface AdapterPayload extends Record<string, unknown> {
  readonly cwd: string
  readonly hook_event_name: AdapterEvent
  readonly tool_input?: unknown | undefined
  readonly tool_name?: string | undefined
  readonly session_id?: string | undefined
  readonly transcript_path?: string | undefined
  readonly rollout_path?: string | undefined
  readonly session_storage_path?: string | undefined
  readonly authorization_harness?:
    | 'agents'
    | 'claude'
    | 'codex'
    | 'opencode'
    | undefined
  readonly wire_protocol?: 'agents' | 'codex' | undefined
}

export interface AdapterBypassPresentation {
  readonly kind: 'bypass'
  readonly phrases: readonly string[]
}

export interface AdapterDispatchResult {
  readonly blocked: boolean
  readonly error?: string | undefined
  readonly text: string
  readonly presentation?: AdapterBypassPresentation | undefined
}
