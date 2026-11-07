import { BALANCER_PORT } from './active-rung.mts'
import { readTypeSafeLoopbackCapability } from './loopback-auth.mts'
import {
  readTypeSafeResponse,
  TYPESAFE_API_ORIGIN,
} from './typesafe-dispatch.mts'

export const TYPESAFE_LOCAL_BASE_URL = `http://127.0.0.1:${BALANCER_PORT}/typesafe`
export const TYPESAFE_CLIENT_TIMEOUT_MS = 10_000
export const TYPESAFE_MODELS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export interface TypeSafeLocalClientConfig {
  readonly apiKey: string
  readonly baseURL: string
}

export function validateTypeSafeModelCatalog(parsed: unknown): void {
  const models =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)['models']
      : undefined
  if (
    !Array.isArray(models) ||
    models.length === 0 ||
    models.some(
      model =>
        typeof model !== 'object' ||
        model === null ||
        !isNonemptyTypeSafeCatalogString(
          (model as Record<string, unknown>)['name'],
        ) ||
        !isNonemptyTypeSafeCatalogString(
          (model as Record<string, unknown>)['description'],
        ) ||
        !isNonemptyTypeSafeCatalogString(
          (model as Record<string, unknown>)['release_date'],
        ),
    )
  ) {
    throw new Error(
      'TypeSafe verification failed. Where: provider model catalog. Saw: an invalid models response. Wanted: the documented bounded catalog. Fix: inspect provider availability and retry.',
    )
  }
}

export function isNonemptyTypeSafeCatalogString(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    !/[\x00-\x1f\x7f]/u.test(value)
  )
}

export async function verifyTypeSafeProviderApiKey(
  apiKey: string,
  options: {
    readonly fetch?: typeof globalThis.fetch | undefined
    readonly timeoutMs?: number | undefined
  } = {},
): Promise<void> {
  const response = await (options.fetch ?? globalThis.fetch)(
    `${TYPESAFE_API_ORIGIN}/v1/models`,
    {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(
        options.timeoutMs ?? TYPESAFE_CLIENT_TIMEOUT_MS,
      ),
    },
  )
  await validateTypeSafeModelsResponse(response)
}

export async function typeSafeLocalClientConfig(
  options: {
    readonly readCapability?: (() => Promise<string | undefined>) | undefined
  } = {},
): Promise<TypeSafeLocalClientConfig> {
  const capability = await (
    options.readCapability ?? readTypeSafeLoopbackCapability
  )()
  if (capability === undefined) {
    throw new Error(
      'TypeSafe client is unavailable. Where: AI balancer loopback capability. Saw: no valid capability. Wanted: a keel-issued local credential. Fix: run pnpm run ai-balancer:service refresh.',
    )
  }
  return { apiKey: capability, baseURL: TYPESAFE_LOCAL_BASE_URL }
}

export async function verifyTypeSafeLocalModels(
  options: {
    readonly fetch?: typeof globalThis.fetch | undefined
    readonly readCapability?: (() => Promise<string | undefined>) | undefined
    readonly timeoutMs?: number | undefined
  } = {},
): Promise<void> {
  const config = await typeSafeLocalClientConfig(options)
  const response = await (options.fetch ?? globalThis.fetch)(
    `${config.baseURL}/v1/models`,
    {
      headers: { authorization: `Bearer ${config.apiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(
        options.timeoutMs ?? TYPESAFE_CLIENT_TIMEOUT_MS,
      ),
    },
  )
  await validateTypeSafeModelsResponse(response)
}

export async function validateTypeSafeModelsResponse(
  response: Response,
): Promise<void> {
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(
      `TypeSafe verification failed. Where: provider models route. Saw: HTTP ${response.status}; wanted a successful bounded response. Fix: check the TypeSafe credential and provider status.`,
    )
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    await response.body?.cancel()
    throw new Error(
      'TypeSafe verification failed. Where: local AI balancer models route. Saw: a non-JSON response. Wanted: application/json. Fix: inspect the supervised balancer and retry.',
    )
  }
  const payload = await readTypeSafeResponse(
    response,
    TYPESAFE_MODELS_MAX_RESPONSE_BYTES,
  )
  let parsed: unknown
  try {
    parsed = JSON.parse(payload.toString('utf8'))
  } catch {
    throw new Error(
      'TypeSafe verification failed. Where: local AI balancer models route. Saw: invalid JSON. Wanted: a bounded model catalog. Fix: inspect the supervised balancer and retry.',
    )
  }
  validateTypeSafeModelCatalog(parsed)
}
