import crypto from 'node:crypto'

import { isPlainObject } from '../../objects/plain-object.mts'

const JOB_GENERATOR_SHA256 =
  'f06be7430ce56a8712efa81a16b4a3fa122e6f0e00bed0f7171c1924dd877b00'
const SECRET_REFERENCE_LIMIT = 512
const SECRET_REFERENCE_LIFETIME_MS = 8 * 60 * 60 * 1000

interface SecretReference {
  touchedAt: number
  values: string[]
  githubToken: string | undefined
}

interface SecretMaskerOptions {
  clock?: (() => number) | undefined
  limit?: number | undefined
  lifetimeMs?: number | undefined
}

function secretMaskFailure(saw: string): Error {
  return new Error(
    `Local CI secret masking is unavailable. Where: job handoff. Saw: ${saw}; wanted complete secret provenance. Fix: restart Local CI with the reviewed adapter before running this job.`,
  )
}

export function validateLocalCiJobGenerator(source: string): void {
  if (
    crypto.createHash('sha256').update(source).digest('hex') !==
    JOB_GENERATOR_SHA256
  ) {
    throw secretMaskFailure('an unknown job generator digest')
  }
}

function secretMaskPatterns(values: readonly string[]): string[] {
  const parts = new Set<string>()
  for (const value of values) {
    for (const part of [value, value.trim(), ...value.split(/[\r\n]/u)]) {
      if (part.length >= 4) {
        parts.add(part)
      }
    }
  }
  return [...parts].map(value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
}

function updateLocalCiGithubToken(
  body: Record<string, unknown>,
  token: string,
): void {
  const variables = body['Variables']
  const tokenVariable = isPlainObject(variables)
    ? variables['system.github.token']
    : undefined
  if (
    !isPlainObject(tokenVariable) ||
    typeof tokenVariable['Value'] !== 'string'
  ) {
    throw secretMaskFailure('an unsupported GitHub token variable')
  }
  const contextData = body['ContextData']
  const githubContext = isPlainObject(contextData)
    ? contextData['github']
    : undefined
  if (
    !isPlainObject(githubContext) ||
    githubContext['t'] !== 2 ||
    !Array.isArray(githubContext['d'])
  ) {
    throw secretMaskFailure('an unsupported typed GitHub context shape')
  }
  const tokenEntry = githubContext['d'].find(
    (entry: unknown) => isPlainObject(entry) && entry['k'] === 'token',
  )
  if (
    !isPlainObject(tokenEntry) ||
    !isPlainObject(tokenEntry['v']) ||
    tokenEntry['v']['t'] !== 0 ||
    typeof tokenEntry['v']['s'] !== 'string'
  ) {
    throw secretMaskFailure('an unsupported typed GitHub token leaf')
  }
  tokenVariable['Value'] = token
  tokenVariable['IsSecret'] = true
  tokenEntry['v']['s'] = token
}

export function createLocalCiSecretMasker(options: SecretMaskerOptions = {}) {
  const clock = options.clock ?? Date.now
  const limit = options.limit ?? SECRET_REFERENCE_LIMIT
  const lifetimeMs = options.lifetimeMs ?? SECRET_REFERENCE_LIFETIME_MS
  const references = new Map<string, SecretReference>()

  function pruneReferences(): void {
    const threshold = clock() - lifetimeMs
    for (const [reference, record] of references) {
      if (record.touchedAt <= threshold) {
        references.delete(reference)
      }
    }
  }

  function captureLocalCiSecrets<T extends Record<string, unknown>>(
    steps: T[],
    secrets: unknown,
  ): T[] {
    pruneReferences()
    if (
      steps.some(
        step =>
          'VowenSecretRef' in step || 'VowenSecretMaskingRequired' in step,
      )
    ) {
      throw secretMaskFailure('preexisting secret provenance')
    }
    if (!isPlainObject(secrets) || steps.length === 0) {
      return steps
    }
    const rawGithubToken = secrets['GITHUB_TOKEN']
    const githubToken =
      typeof rawGithubToken === 'string' && rawGithubToken.trim().length >= 4
        ? rawGithubToken
        : undefined
    const serialized = JSON.stringify(steps)
    const values = [
      ...new Set([
        ...Object.values(secrets).filter(
          (value): value is string =>
            typeof value === 'string' &&
            value.trim().length >= 4 &&
            serialized.includes(JSON.stringify(value).slice(1, -1)),
        ),
        ...(githubToken ? [githubToken] : []),
      ]),
    ]
    if (values.length === 0 && !githubToken) {
      return steps
    }
    if (
      values.length > 256 ||
      values.reduce((total, value) => total + value.length, 0) > 262_144
    ) {
      throw secretMaskFailure('an oversized secret set')
    }
    if (references.size >= limit) {
      throw secretMaskFailure('a full secret reference cache')
    }
    const reference = crypto.randomUUID()
    references.set(reference, {
      touchedAt: clock(),
      values,
      githubToken,
    })
    return steps.map(step => ({
      __proto__: null,
      ...step,
      VowenSecretMaskingRequired: true,
      VowenSecretRef: reference,
    }))
  }

  function resolveSecretReference(
    payload: unknown,
  ): SecretReference | undefined {
    pruneReferences()
    if (!isPlainObject(payload) || !Array.isArray(payload['steps'])) {
      return undefined
    }
    let resolved: SecretReference | undefined
    for (const step of payload['steps']) {
      if (!isPlainObject(step)) {
        continue
      }
      const reference = step['VowenSecretRef']
      if (
        reference === undefined &&
        step['VowenSecretMaskingRequired'] === undefined
      ) {
        continue
      }
      if (
        step['VowenSecretMaskingRequired'] !== true ||
        typeof reference !== 'string'
      ) {
        throw secretMaskFailure('incomplete secret provenance')
      }
      const record = references.get(reference)
      if (!record) {
        throw secretMaskFailure('an unknown or expired secret reference')
      }
      record.touchedAt = clock()
      if (resolved && resolved !== record) {
        throw secretMaskFailure('conflicting secret provenance references')
      }
      resolved = record
    }
    return resolved
  }

  function maskLocalCiJobResponse<T extends { Body: string }>(
    payload: unknown,
    response: T,
  ): T {
    const reference = resolveSecretReference(payload)
    if (!reference) {
      return response
    }
    const values = reference.values
    let body: unknown
    try {
      body = JSON.parse(response.Body)
    } catch {
      throw secretMaskFailure('an invalid job response')
    }
    if (
      !isPlainObject(body) ||
      !isPlainObject(body['Variables']) ||
      !Array.isArray(body['MaskHints'])
    ) {
      throw secretMaskFailure('an unsupported job response')
    }
    const variables = Object.values(body['Variables'])
    for (let index = 0, { length } = variables; index < length; index += 1) {
      const variable = variables[index]
      if (!isPlainObject(variable) || typeof variable['Value'] !== 'string') {
        continue
      }
      const value = variable['Value']
      const lines = value
        .trim()
        .split(/[\r\n]/u)
        .map(line => line.trim())
        .filter(Boolean)
      if (
        lines.every(line => line.length >= 4) &&
        values.some(secret => value.includes(secret))
      ) {
        variable['IsSecret'] = true
      }
    }
    if (reference.githubToken) {
      updateLocalCiGithubToken(body, reference.githubToken)
    }
    body['MaskHints'].push(
      ...secretMaskPatterns(values).map(Value => ({
        __proto__: null,
        Type: 2,
        Value,
      })),
    )
    return { __proto__: null, ...response, Body: JSON.stringify(body) }
  }

  return { __proto__: null, captureLocalCiSecrets, maskLocalCiJobResponse }
}

export const localCiSecretMasker = createLocalCiSecretMasker()
