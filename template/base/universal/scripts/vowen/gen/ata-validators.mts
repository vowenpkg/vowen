import crypto from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { minifySync } from 'rolldown/utils'

import { ToolsConfig } from '../lib/external-tools-schema.mts'
import { loadAtaModule } from '../lib/ata-loader.mts'
import { orderSchemaValidationErrors } from '../lib/schema-error-order.mts'
import { LockstepManifestSchema } from '../lockstep/schema.mts'
import { ATA_VALIDATORS_PATH } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'

import type { TSchema } from '@sinclair/typebox'
import type {
  schemaHash as ataSchemaHash,
  toStandaloneModule as ataToStandaloneModule,
} from 'ata-validator/build'
import type { ValidatorConstructor } from 'ata-validator'
import type { ScriptMeta } from '../process/main/run.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

const require = createRequire(import.meta.url)
export interface AtaBuild {
  schemaHash: typeof ataSchemaHash
  toStandaloneModule: typeof ataToStandaloneModule
}
const ataBuild = loadAtaModule('ata-validator/build') as AtaBuild
const ataPackage = require('ata-validator/package.json') as {
  readonly version: string
}
const logger = getScriptLogger()

export const ATA_ARTIFACT_FORMAT_VERSION = 1
export type AtaSchemaKey = 'external-tools' | 'lockstep-manifest'

export interface AtaValidatorSpec {
  readonly key: AtaSchemaKey
  readonly schema: TSchema
  readonly source: string
}

export interface AtaArtifactMetrics {
  readonly gzipBytes: number
  readonly rawBytes: number
  readonly sha256: string
}

export type AtaCompilerOptions = Omit<
  NonNullable<Parameters<typeof ataToStandaloneModule>[1]>,
  'onWarning'
>

export const ATA_VALIDATOR_SPECS: readonly AtaValidatorSpec[] = [
  {
    key: 'external-tools',
    schema: ToolsConfig,
    source: 'scripts/vowen/lib/external-tools-schema.mts',
  },
  {
    key: 'lockstep-manifest',
    schema: LockstepManifestSchema,
    source: 'scripts/vowen/lockstep/schema.mts',
  },
]

export const ATA_RUNTIME_COMPILER_OPTIONS = Object.freeze({
  abortEarly: false,
  format: 'cjs' as const,
  source: false,
  strictSchema: true,
  useDefaults: false,
})

export const ATA_HOOK_COMPILER_OPTIONS = Object.freeze({
  abortEarly: true,
  format: 'esm' as const,
  source: false,
  strictSchema: true,
  useDefaults: false,
})

export const ATA_ARTIFACT_SIZE_LIMITS = Object.freeze({
  gzipBytes: 85_000,
  rawBytes: 1_100_000,
})

const ATA_PARITY_PROBES = {
  __proto__: null,
  'external-tools': [
    { description: 'fictional tools', tools: {} },
    { description: 1, surprise: true },
  ],
  'lockstep-manifest': [
    { rows: [] },
    {
      rows: [
        {
          id: 'Invalid ID',
          kind: 'version-pin',
          pinned_sha: 'short',
          surprise: true,
          upgrade_policy: 'unknown',
          upstream: 42,
        },
      ],
    },
  ],
} as Record<AtaSchemaKey, readonly unknown[]>

function compileAtaModule(
  spec: AtaValidatorSpec,
  config: AtaCompilerOptions,
): string {
  const warnings: string[] = []
  const source = ataBuild.toStandaloneModule(spec.schema, {
    ...config,
    onWarning: warning => warnings.push(warning),
  })
  if (source === null) {
    throw new Error(
      `What: ATA did not generate a standalone validator.\nWhere: ${spec.source}.\nSaw: a null standalone module; wanted: dependency-free JavaScript.\nFix: keep this schema on the runtime validator or make its features AOT-compatible.`,
    )
  }
  if (warnings.length > 0) {
    throw new Error(
      `What: ATA generated a degraded validator.\nWhere: ${spec.source}.\nSaw: ${warnings.join('; ')}; wanted: complete ordered errors.\nFix: make the schema fully AOT-compatible before publishing it.`,
    )
  }
  return source
}

function compactAtaModule(source: string, label: string): string {
  const output = minifySync(`${label}.cjs`, source, {
    codegen: { legalComments: 'inline', removeWhitespace: true },
    compress: { keepNames: { class: true, function: true } },
    mangle: false,
    module: false,
    sourcemap: false,
  })
  if (output.errors.length > 0) {
    throw new Error(
      `What: ATA validator formatting failed.\nWhere: ${label}.\nSaw: ${output.errors.length} JavaScript parse errors; wanted: valid standalone JavaScript.\nFix: inspect the generated ATA module before publishing it.`,
    )
  }
  return output.code
}

function assertPortableAtaSource(source: string, label: string): void {
  const forbidden = [
    {
      description: 'an external import',
      // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
      matches: source.includes('import ') || source.includes('import('),
    },
    {
      description: 'an external require',
      // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
      matches: source.includes('require('),
    },
    {
      description: 'an absolute Unix path',
      // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
      matches: ['/Users/', '/home/', '/private/', '/tmp/'].some(value =>
        // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
        source.includes(value),
      ),
    },
    // Drive letter, colon, then a Windows path separator.
    {
      description: 'an absolute Windows path',
      // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
      matches: /[A-Z]:\\/u.test(source),
    },
    {
      description: 'a generated timestamp',
      // ISO date, `T`, then an hours:minutes:seconds time.
      // oxlint-disable-next-line keel/no-source-sniffing -- emitted bytes
      matches: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u.test(source),
    },
  ]
  for (let index = 0, { length } = forbidden; index < length; index += 1) {
    const rule = forbidden[index]!
    if (rule.matches) {
      throw new Error(
        `What: ATA emitted ${rule.description}.\nWhere: ${label}.\nSaw: non-portable generated JavaScript; wanted: a dependency-free deterministic module.\nFix: update the generator or ATA emitter before publishing.`,
      )
    }
  }
}

function wrapCommonJsModule(source: string): string {
  return `(() => {\n  const module = { exports: {} }\n  const exports = module.exports\n${source}\n  return module.exports\n})()`
}

interface AtaParityError {
  readonly instancePath: string
  readonly message: string
  readonly schemaPath: string
}

interface AtaParityResult {
  readonly errors: readonly AtaParityError[]
  readonly valid: boolean
}

interface GeneratedParityArtifact {
  readonly validators: Record<
    AtaSchemaKey,
    { readonly validate: (data: unknown) => AtaParityResult }
  >
}

function validationSignature(result: AtaParityResult): string {
  return JSON.stringify({
    errors: result.errors.map(error => ({
      __proto__: null,
      instancePath: error.instancePath,
      message: error.message,
    })),
    valid: result.valid,
  })
}

export function measureAtaArtifact(source: string): AtaArtifactMetrics {
  return {
    __proto__: null,
    gzipBytes: gzipSync(source).byteLength,
    rawBytes: Buffer.byteLength(source),
    sha256: crypto.createHash('sha256').update(source).digest('hex'),
  } as AtaArtifactMetrics
}

function assertAtaArtifactSize(metrics: AtaArtifactMetrics): void {
  if (
    metrics.rawBytes > ATA_ARTIFACT_SIZE_LIMITS.rawBytes ||
    metrics.gzipBytes > ATA_ARTIFACT_SIZE_LIMITS.gzipBytes
  ) {
    throw new Error(
      `What: the ATA validator artifact exceeded its size budget.\nWhere: generated keel validator bundle.\nSaw: ${metrics.rawBytes} raw bytes and ${metrics.gzipBytes} gzip bytes; wanted: at most ${ATA_ARTIFACT_SIZE_LIMITS.rawBytes} raw and ${ATA_ARTIFACT_SIZE_LIMITS.gzipBytes} gzip bytes.\nFix: inspect the generated validators and approve a measured budget change or reduce the schemas.`,
    )
  }
}

export function assertAtaRuntimeParity(outputPath: string): void {
  const resolved = require.resolve(outputPath)
  const artifact: GeneratedParityArtifact = require(resolved)
  const runtime = loadAtaModule('ata-validator') as {
    readonly Validator: ValidatorConstructor
  }
  try {
    for (let i = 0, { length } = ATA_VALIDATOR_SPECS; i < length; i += 1) {
      const spec = ATA_VALIDATOR_SPECS[i]!
      const generatedValidator = artifact.validators[spec.key]
      const runtimeValidator = new runtime.Validator(spec.schema, {
        useDefaults: false,
      })
      for (const probe of ATA_PARITY_PROBES[spec.key]) {
        const generatedResult = generatedValidator.validate(probe)
        const generated = validationSignature({
          valid: generatedResult.valid,
          errors: orderSchemaValidationErrors(
            spec.schema,
            generatedResult.errors,
          ),
        })
        const interpreted = validationSignature(
          runtimeValidator.validate(probe),
        )
        if (generated !== interpreted) {
          throw new Error(
            `What: an ATA generated validator differs from runtime validation.\nWhere: ${spec.source}.\nSaw: ${generated}; wanted: ${interpreted}.\nFix: preserve ordered validation errors before publishing the generated artifact.`,
          )
        }
      }
    }
  } finally {
    delete require.cache[resolved]
  }
}

export function renderAtaRuntimeValidators(
  specs: readonly AtaValidatorSpec[] = ATA_VALIDATOR_SPECS,
  compilerOptions: AtaCompilerOptions = ATA_RUNTIME_COMPILER_OPTIONS,
): string {
  const ordered = [...specs].toSorted((left, right) =>
    left.key.localeCompare(right.key),
  )
  const entries = ordered.map(spec => {
    const source = compactAtaModule(
      compileAtaModule(spec, compilerOptions),
      spec.source,
    )
    assertPortableAtaSource(source, spec.source)
    return `  ${JSON.stringify(spec.key)}: ${wrapCommonJsModule(source)}`
  })
  const schemaHashes = Object.fromEntries(
    ordered.map(spec => [spec.key, ataBuild.schemaHash(spec.schema)]),
  )
  const metadata = {
    ataVersion: ataPackage.version,
    compilerOptions,
    formatVersion: ATA_ARTIFACT_FORMAT_VERSION,
    moduleFormat: 'cjs',
    schemaHashes,
  }
  return (
    '// GENERATED by scripts/vowen/gen/ata-validators.mts.\n' +
    "'use strict'\n" +
    `const metadata = Object.freeze(${JSON.stringify(metadata)})\n` +
    `const validators = Object.freeze({\n${entries.join(',\n')}\n})\n` +
    'module.exports = Object.freeze({ metadata, validators })\n'
  )
}

export function renderAtaHookValidator(): string {
  const spec = ATA_VALIDATOR_SPECS.find(row => row.key === 'external-tools')
  if (spec === undefined) {
    throw new Error(
      'What: the ATA hook schema is missing.\nWhere: ATA_VALIDATOR_SPECS.\nSaw: no external-tools entry; wanted: one hook validator.\nFix: restore the external-tools registry entry.',
    )
  }
  const source = compileAtaModule(spec, ATA_HOOK_COMPILER_OPTIONS)
  assertPortableAtaSource(source, spec.source)
  return (
    '// GENERATED by scripts/vowen/gen/hook-validators.mts.\n' +
    '// @ts-nocheck\n' +
    source.replace('// Auto-generated by ata-validator — do not edit.\n', '') +
    'export { isValid as checkToolsConfig }\n'
  )
}

export function writeAtaRuntimeValidators(
  outputPath: string,
): AtaArtifactMetrics {
  const source = renderAtaRuntimeValidators()
  const repeatedSource = renderAtaRuntimeValidators()
  const metrics = measureAtaArtifact(source)
  if (metrics.sha256 !== measureAtaArtifact(repeatedSource).sha256) {
    throw new Error(
      `What: ATA validator generation is not deterministic.\nWhere: ${outputPath}.\nSaw: two source generations with different SHA-256 values; wanted: byte-identical output.\nFix: remove process-specific state from the generated module.`,
    )
  }
  assertAtaArtifactSize(metrics)
  mkdirSync(path.dirname(outputPath), { recursive: true })
  const temporary = `${outputPath}.${process.pid}.tmp.cjs`
  writeFileSync(temporary, source)
  try {
    assertAtaRuntimeParity(temporary)
    renameSync(temporary, outputPath)
  } catch (cause) {
    safeDeleteSync(temporary)
    throw cause
  }
  return metrics
}

export function main(): void {
  const outputPath =
    getEnvValue('KEEL_ATA_VALIDATORS_OUT') || ATA_VALIDATORS_PATH
  const metrics = writeAtaRuntimeValidators(outputPath)
  logger.log(
    `Wrote ${outputPath}. The keel-pack size delta is ${metrics.rawBytes} raw bytes and ${metrics.gzipBytes} gzip bytes.`,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'generates dependency-free ATA validators for keel schemas known at build time',
  help: 'Usage: node scripts/vowen/gen/ata-validators.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
