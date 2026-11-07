import { Buffer } from 'node:buffer'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

export const CREDENTIAL_PROMPT_MAX_FRAME_BYTES = 1_048_576
export const CREDENTIAL_PROMPT_MAX_CLIENTS = 128
export const CREDENTIAL_PROMPT_FAILURE =
  'Keychain request could not complete. Finish the pending prompt. For an interrupted request, see docs/vowen/agents.md/token-hygiene.md.'
export interface CredentialPromptCoordinatorOptions {
  readonly socketPath?: string | undefined
  readonly metadataPath?: string | undefined
}

export interface CredentialPromptRequest {
  readonly type: 'request'
  readonly id: string
  readonly key: string | null
}

export interface CredentialPromptGrant {
  readonly type: 'grant' | 'accepted'
  readonly id: string
}

export interface CredentialPromptComplete {
  readonly type: 'complete'
  readonly id: string
  readonly ok: boolean
  readonly value?: unknown | undefined
}

export interface CredentialPromptResult {
  readonly type: 'result'
  readonly id: string
  readonly ok: boolean
  readonly value?: unknown | undefined
}

export type CredentialPromptMessage =
  | CredentialPromptRequest
  | CredentialPromptGrant
  | CredentialPromptComplete
  | CredentialPromptResult

export function encodeCredentialPromptFrame(
  message: CredentialPromptMessage,
): string {
  let frame: string | undefined
  try {
    frame = JSON.stringify(message)
  } catch {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if (
    frame === undefined ||
    Buffer.byteLength(frame, 'utf8') + 1 > CREDENTIAL_PROMPT_MAX_FRAME_BYTES
  ) {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  return `${frame}\n`
}

export function decodeCredentialPromptFrame(
  frame: string,
): CredentialPromptMessage {
  let value: unknown
  try {
    value = JSON.parse(frame)
  } catch {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if (!isPlainObject(value) || typeof value['id'] !== 'string') {
    throw new Error(CREDENTIAL_PROMPT_FAILURE)
  }
  if (
    value['type'] === 'request' &&
    (typeof value['key'] === 'string' || value['key'] === null)
  ) {
    return { type: 'request', id: value['id'], key: value['key'] }
  }
  if (value['type'] === 'accepted' || value['type'] === 'grant') {
    return { type: value['type'], id: value['id'] }
  }
  if (
    (value['type'] === 'complete' || value['type'] === 'result') &&
    typeof value['ok'] === 'boolean'
  ) {
    const type = value['type']
    return Object.hasOwn(value, 'value')
      ? { type, id: value['id'], ok: value['ok'], value: value['value'] }
      : { type, id: value['id'], ok: value['ok'] }
  }
  throw new Error(CREDENTIAL_PROMPT_FAILURE)
}
