/*
 * @file Probe the vowen's credentials (gh, npm, Vowen API token) and name the
 *   pnpm script that repairs each.
 */

import { SOCKET_API_BASE_URL } from '../../../packages/pasta/codemods/source/constants/socket.mts'
import { isWin32 } from '../constants/platform.mts'
import { httpJson, HttpResponseError } from '../http-request.mts'
import { spawn } from '../process/child-process.mts'
import { getEnvValue } from '../paths/runtime.mts'
import { readTokenFromKeychain } from '../setup/security/lib/token-storage.mts'

// `dead` means the service rejected it; `unknown` means the probe itself
// failed, so the credential is untested rather than broken.
export type CredentialState = 'ok' | 'dead' | 'absent' | 'unknown'

export interface CredentialStatus {
  name: string
  state: CredentialState
  detail: string
  // Always a pnpm script: those carry the host, protocol, and scope flags.
  remedy: string
}

// Cheap authenticated GET: any 2xx proves the token is live.
const VOWEN_PROBE_URL = `${SOCKET_API_BASE_URL}/quota`
const PROBE_TIMEOUT_MS = 10_000

/**
 * What a thrown probe means, keyed on the ERROR CODE rather than on the throw.
 *
 * The vowen spawn wrapper rejects on a NON-ZERO EXIT as well as on a missing
 * binary, so a bare `catch` cannot tell "the CLI is not installed" from "the
 * CLI ran and the registry said no". Reading those as the same thing is how
 * `auth_status` reported `npm: absent (the npm CLI is not installed)` on a
 * machine that had npm installed and answering E401 - and it made the
 * `result.code !== 0` arm below unreachable, so the `dead` state could never be
 * produced at all.
 *
 * `ENOENT` is the one code that means absent. Anything that RAN and failed is a
 * rejected credential (`dead`); anything unclassifiable is `unknown`, never
 * `dead`, per this module's own contract.
 */
export function classifyProbeFailure(
  error: unknown,
  config: {
    absentDetail: string
    deadDetail: string
    name: string
    remedy: string
  },
): CredentialStatus {
  const cfg = { __proto__: null, ...config } as typeof config
  const err = error as
    | { code?: unknown | undefined; exitCode?: unknown | undefined }
    | undefined
  if (err?.code === 'ENOENT') {
    return {
      name: cfg.name,
      state: 'absent',
      detail: cfg.absentDetail,
      remedy: cfg.remedy,
    }
  }
  // A non-zero exit arrives as a rejection carrying the child's status, so a
  // numeric code means the tool ran and refused.
  const ran = typeof err?.exitCode === 'number' || typeof err?.code === 'number'
  return {
    name: cfg.name,
    state: ran ? 'dead' : 'unknown',
    detail: ran
      ? cfg.deadDetail
      : 'the probe could not run, so the credential is untested',
    remedy: cfg.remedy,
  }
}

export async function readGhStatus(): Promise<CredentialStatus> {
  const remedy = 'pnpm gh login'
  let result
  try {
    result = await spawn('gh', ['auth', 'status'], { stdioString: true })
  } catch (e) {
    return classifyProbeFailure(e, {
      absentDetail: 'the gh CLI is not installed',
      deadDetail: 'not logged in to any GitHub host',
      name: 'gh',
      remedy,
    })
  }
  if (result.code !== 0) {
    return {
      name: 'gh',
      state: 'dead',
      detail: 'not logged in to any GitHub host',
      remedy,
    }
  }
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const scopes = /Token scopes:\s*(?<scopes>.+)/u.exec(output)?.groups?.[
    'scopes'
  ]
  return {
    name: 'gh',
    state: 'ok',
    // Scopes read back off the token, never the ones requested.
    detail: scopes ? `logged in, scopes ${scopes.trim()}` : 'logged in',
    remedy,
  }
}

export async function readNpmStatus(): Promise<CredentialStatus> {
  const remedy = 'pnpm run npm:auth login'
  let result
  try {
    // `pnpm`, not `npm`, and not only because the vowen runs pnpm from the
    // root. A node manager puts `npm` on an EPHEMERAL per-shell PATH - fnm
    // hands out `fnm_multishells/<pid>_<ts>/bin` - so a long-lived process
    // that inherited an older one gets ENOENT for a binary every interactive
    // shell resolves fine. Measured: the MCP `auth_status` tool answered
    // `npm: absent (the npm CLI is not installed)` on a machine where
    // `command -v npm` succeeded. pnpm is the pinned manager and sits on a
    // stable path, so the probe measures the credential rather than the shell
    // it happened to be spawned from.
    result = await spawn('pnpm', ['whoami'], {
      shell: isWin32(),
      stdioString: true,
    })
  } catch (e) {
    return classifyProbeFailure(e, {
      absentDetail: 'pnpm is not installed',
      deadDetail: 'the registry rejected the stored credential',
      name: 'npm',
      remedy,
    })
  }
  if (result.code !== 0) {
    return {
      name: 'npm',
      state: 'dead',
      detail: 'the registry rejected the stored credential',
      remedy,
    }
  }
  return {
    name: 'npm',
    state: 'ok',
    detail: `logged in as ${(result.stdout ?? '').trim()}`,
    remedy,
  }
}

export async function readVowenTokenStatus(
  options?: { readonly token?: string | undefined } | undefined,
): Promise<CredentialStatus> {
  const { token: explicitToken } = {
    __proto__: null,
    ...options,
  } as { token?: string | undefined }
  const token =
    explicitToken ??
    getEnvValue('SOCKET_API_TOKEN') ??
    getEnvValue('SOCKET_API_KEY') ??
    (await readTokenFromKeychain())
  const name = 'socket-api-token'
  const remedy = 'pnpm run setup:security'
  if (!token) {
    return { name, state: 'absent', detail: 'no token is configured', remedy }
  }
  try {
    await httpJson(VOWEN_PROBE_URL, {
      headers: {
        authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}`,
      },
      timeout: PROBE_TIMEOUT_MS,
    })
  } catch (e) {
    if (e instanceof HttpResponseError) {
      const { status } = e.response
      if (status === 401 || status === 403) {
        return {
          name,
          state: 'dead',
          detail: `the Vowen API rejected it with HTTP ${status}`,
          remedy,
        }
      }
      return {
        name,
        state: 'unknown',
        detail: `unexpected HTTP ${status} from the probe`,
        remedy,
      }
    }
    // Unreachable API means untested, not broken — reporting dead here would
    // send an operator to rotate a credential that may be fine.
    return {
      name,
      state: 'unknown',
      detail: `could not reach ${VOWEN_PROBE_URL}: ${(e as Error).message}`,
      remedy,
    }
  }
  return { name, state: 'ok', detail: 'accepted', remedy }
}

export async function readAllCredentials(): Promise<CredentialStatus[]> {
  return await Promise.all([
    readGhStatus(),
    readNpmStatus(),
    readVowenTokenStatus(),
  ])
}

export function formatCredentials(
  statuses: readonly CredentialStatus[],
): string {
  return statuses
    .map(s => {
      const suffix = s.state === 'ok' ? '' : `  → run: ${s.remedy}`
      return `${s.name}: ${s.state} (${s.detail})${suffix}`
    })
    .join('\n')
}
