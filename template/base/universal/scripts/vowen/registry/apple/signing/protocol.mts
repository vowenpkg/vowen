const APPLE_SIGNING_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u
const APPLE_SIGNING_ARTIFACT_PREFIX = 'apple-signing-request-'
const APPLE_SIGNING_DRAFT_REPOSITORIES = new Set([
  'example-org/code-sign',
  'example-org/sockeye',
])

export type AppleSigningDraftReadApi = (
  endpoint: string,
  options?: {
    method?: 'GET' | 'POST' | undefined
    input?: unknown | undefined
    token?: string | undefined
  },
) => Promise<Buffer>

export function createAppleSigningDraftReadApi(
  repository: string,
  releaseId: number,
  token: string,
  api: AppleSigningDraftReadApi,
): AppleSigningDraftReadApi {
  if (
    !APPLE_SIGNING_DRAFT_REPOSITORIES.has(repository) ||
    !Number.isSafeInteger(releaseId) ||
    releaseId <= 0 ||
    !token
  ) {
    throw new Error('Apple signing draft inspection binding is invalid.')
  }
  const expectedEndpoint = `repos/${repository}/releases/${releaseId}`
  return (endpoint, options) => {
    if (
      endpoint !== expectedEndpoint ||
      (options?.method !== undefined && options.method !== 'GET') ||
      options?.input !== undefined ||
      options?.token !== undefined
    ) {
      throw new Error(
        'Apple signing draft inspection only permits its bound GET.',
      )
    }
    return api(expectedEndpoint, { method: 'GET', token })
  }
}

function appleSigningArtifactName(prefix: string, requestId: string): string {
  if (!APPLE_SIGNING_REQUEST_ID.test(requestId)) {
    throw new Error('Apple signing request ID is invalid.')
  }
  return `${prefix}${requestId}`
}

export function appleSigningRequestArtifactName(requestId: string): string {
  return appleSigningArtifactName(APPLE_SIGNING_ARTIFACT_PREFIX, requestId)
}

export function appleSigningInputArtifactName(requestId: string): string {
  return appleSigningArtifactName('apple-signing-input-', requestId)
}

export function isAppleSigningRequestArtifactName(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(APPLE_SIGNING_ARTIFACT_PREFIX) &&
    APPLE_SIGNING_REQUEST_ID.test(
      value.slice(APPLE_SIGNING_ARTIFACT_PREFIX.length),
    )
  )
}
