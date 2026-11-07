import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { ATA_VALIDATORS_PATH } from '../paths.mts'
import { loadAtaModule } from './ata-loader.mts'
import { orderSchemaValidationErrors } from './schema-error-order.mts'

import type { Static, TSchema } from '@sinclair/typebox'
import type {
  Validator as AtaValidator,
  ValidatorConstructor,
} from 'ata-validator'

export type GeneratedSchemaKey = 'external-tools' | 'lockstep-manifest'

export interface SchemaValidationIssue {
  message: string
  path: string[]
}

export type SchemaValidationResult<Schema extends TSchema> =
  | {
      errors: SchemaValidationIssue[]
      ok: false
    }
  | {
      ok: true
      value: Static<Schema>
    }

interface GeneratedValidationError {
  readonly instancePath: string
  readonly message: string
  readonly schemaPath: string
}

interface GeneratedValidationResult {
  readonly errors: readonly GeneratedValidationError[]
  readonly valid: boolean
}

interface GeneratedValidator {
  readonly schemaHash: string
  readonly validate: (data: unknown) => GeneratedValidationResult
}

interface GeneratedArtifactMetadata {
  readonly compilerOptions: Record<string, unknown>
  readonly formatVersion: 1
  readonly moduleFormat: 'cjs'
  readonly schemaHashes: Record<string, unknown>
}

const require = createRequire(import.meta.url)
const validators = new WeakMap<object, AtaValidator<unknown>>()

function canonicalSchemaValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalSchemaValue).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .toSorted()
    .filter(key => record[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${canonicalSchemaValue(record[key])}`)
  return `{${entries.join(',')}}`
}

function fnv1a(value: string, seed: number): number {
  let result = seed >>> 0
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 0x01_00_01_93) >>> 0
  }
  return result >>> 0
}

function schemaHash(schema: TSchema): string {
  const canonical = canonicalSchemaValue(schema)
  return (
    fnv1a(canonical, 0x81_1c_9d_c5).toString(16).padStart(8, '0') +
    fnv1a(canonical, 0xcb_f2_9c_e4).toString(16).padStart(8, '0')
  )
}

function corruptArtifact(detail: string): Error {
  return new Error(
    `What: the shipped ATA validator artifact is invalid.\nWhere: ${ATA_VALIDATORS_PATH}.\nSaw: ${detail}; wanted: format 1 validators matching the current schemas.\nFix: hydrate a current keel pack or rebuild the keel-pack artifact.`,
  )
}

function validateArtifactMetadata(
  metadata: unknown,
): GeneratedArtifactMetadata {
  if (!isPlainObject(metadata) || metadata['formatVersion'] !== 1) {
    throw corruptArtifact('the format version is missing or unsupported')
  }
  if (metadata['moduleFormat'] !== 'cjs') {
    throw corruptArtifact('the module format is not cjs')
  }
  const compilerOptions = metadata['compilerOptions']
  if (!isPlainObject(compilerOptions)) {
    throw corruptArtifact('the compiler options are missing')
  }
  if (
    compilerOptions['abortEarly'] !== false ||
    compilerOptions['format'] !== 'cjs' ||
    compilerOptions['source'] !== false ||
    compilerOptions['strictSchema'] !== true ||
    compilerOptions['useDefaults'] !== false
  ) {
    throw corruptArtifact('the compiler options weaken detailed validation')
  }
  const schemaHashes = metadata['schemaHashes']
  if (!isPlainObject(schemaHashes)) {
    throw corruptArtifact('the schema hash registry is missing')
  }
  return {
    compilerOptions,
    formatVersion: 1,
    moduleFormat: 'cjs',
    schemaHashes,
  }
}

function loadGeneratedValidator(
  schema: TSchema,
  key: GeneratedSchemaKey,
): GeneratedValidator | undefined {
  if (!existsSync(ATA_VALIDATORS_PATH)) {
    return undefined
  }
  let artifact: unknown
  try {
    artifact = require(ATA_VALIDATORS_PATH)
  } catch (cause) {
    throw new Error(
      corruptArtifact('the CommonJS module did not load').message,
      {
        cause,
      },
    )
  }
  if (!isPlainObject(artifact)) {
    throw corruptArtifact('the module export is not an object')
  }
  const metadata = validateArtifactMetadata(artifact['metadata'])
  const generatedValidators = artifact['validators']
  if (!isPlainObject(generatedValidators)) {
    throw corruptArtifact('the validator registry is missing')
  }
  const validator = generatedValidators[key]
  if (
    !isPlainObject(validator) ||
    typeof validator['validate'] !== 'function'
  ) {
    throw corruptArtifact(`validator ${key} is missing`)
  }
  const expectedHash = schemaHash(schema)
  if (
    validator['schemaHash'] !== expectedHash ||
    metadata.schemaHashes[key] !== expectedHash
  ) {
    throw corruptArtifact(`validator ${key} has a stale schema hash`)
  }
  return validator as unknown as GeneratedValidator
}

function runtimeValidator(schema: TSchema): AtaValidator<unknown> {
  let validator = validators.get(schema)
  if (validator === undefined) {
    const runtime = loadAtaModule('ata-validator') as {
      Validator: ValidatorConstructor
    }
    validator = new runtime.Validator<unknown>(schema, { useDefaults: false })
    validators.set(schema, validator)
  }
  return validator
}

function decodeInstancePath(instancePath: string): string[] {
  if (!instancePath) {
    return []
  }
  return instancePath
    .slice(1)
    .split('/')
    .map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
}

export function parseSchema<Schema extends TSchema>(
  schema: Schema,
  data: unknown,
  generatedKey?: GeneratedSchemaKey | undefined,
): Static<Schema> {
  const result = validateSchema(schema, data, generatedKey)
  if (result.ok) {
    return result.value
  }
  throw new TypeError(
    result.errors
      .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n'),
  )
}

export function validateSchema<Schema extends TSchema>(
  schema: Schema,
  data: unknown,
  generatedKey?: GeneratedSchemaKey | undefined,
): SchemaValidationResult<Schema> {
  const generatedValidator =
    generatedKey === undefined
      ? undefined
      : loadGeneratedValidator(schema, generatedKey)
  const validator = generatedValidator ?? runtimeValidator(schema)
  const result = validator.validate(data)
  if (result.valid) {
    return { ok: true, value: data as Static<Schema> }
  }
  const orderedErrors =
    generatedValidator === undefined
      ? result.errors
      : orderSchemaValidationErrors(schema, result.errors)
  return {
    errors: orderedErrors.map(error => ({
      __proto__: null,
      message: error.message,
      path: decodeInstancePath(error.instancePath),
    })),
    ok: false,
  }
}
