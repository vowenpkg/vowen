/**
 * @file Public types and error definitions for `@vowen/bom`.
 */

export type Ecosystem =
  | 'bun'
  | 'cargo'
  | 'cocoapods'
  | 'composer'
  | 'go'
  | 'gradle'
  | 'hex'
  | 'maven'
  | 'npm'
  | 'nuget'
  | 'pnpm'
  | 'pypi'
  | 'rubygems'
  | 'swift'
  | 'yarn'

export type SbomFormat = 'cyclonedx' | 'spdx'
export type CycloneDxSpecVersion = '1.5' | '1.6'
export type SbomScope = 'auto' | 'project' | 'workspace'

export type SbomErrorCode =
  | 'SBOM_ABORTED'
  | 'SBOM_GENERATION_FAILED'
  | 'SBOM_INVALID_OPTIONS'
  | 'SBOM_INVALID_PROJECT'
  | 'SBOM_NO_INPUT'

export class SbomGenerationError extends Error {
  readonly code: SbomErrorCode
  constructor(
    code: SbomErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'SbomGenerationError'
    this.code = code
  }
}

export interface BomHash {
  readonly alg: 'SHA-256' | 'SHA-512' | 'SHA-1'
  readonly content: string
}

export interface BomProperty {
  readonly name: string
  readonly value: string
}

export interface BomComponent {
  readonly type: 'application' | 'library' | 'framework' | 'file'
  readonly 'bom-ref': string
  readonly group?: string | undefined
  readonly name: string
  readonly version?: string | undefined
  readonly purl: string
  readonly scope?: 'required' | 'optional' | 'excluded' | undefined
  readonly hashes?: readonly BomHash[] | undefined
  readonly licenses?:
    | ReadonlyArray<{ readonly license: { readonly id: string } }>
    | undefined
  readonly properties?: readonly BomProperty[] | undefined
}

export interface BomDependency {
  readonly ref: string
  readonly dependsOn?: readonly string[] | undefined
}

export interface CycloneDxDocument {
  readonly bomFormat: 'CycloneDX'
  readonly specVersion: CycloneDxSpecVersion
  readonly serialNumber: string
  readonly version: number
  readonly metadata: {
    readonly timestamp: string
    readonly tools: {
      readonly components: ReadonlyArray<{
        readonly type: 'application'
        readonly name: string
        readonly version: string
      }>
    }
    readonly component?: BomComponent | undefined
  }
  readonly components: readonly BomComponent[]
  readonly dependencies: readonly BomDependency[]
}

export interface SpdxExternalRef {
  readonly referenceCategory: 'PACKAGE-MANAGER'
  readonly referenceType: 'purl'
  readonly referenceLocator: string
}

export interface SpdxPackage {
  readonly SPDXID: string
  readonly name: string
  readonly versionInfo?: string | undefined
  readonly downloadLocation: string
  readonly filesAnalyzed: false
  readonly licenseConcluded?: string | undefined
  readonly externalRefs: readonly SpdxExternalRef[]
}

export interface SpdxRelationship {
  readonly spdxElementId: string
  readonly relationshipType: 'DESCRIBES' | 'DEPENDS_ON'
  readonly relatedSpdxElement: string
}

export interface SpdxDocument {
  readonly spdxVersion: 'SPDX-2.3'
  readonly dataLicense: 'CC0-1.0'
  readonly SPDXID: 'SPDXRef-DOCUMENT'
  readonly name: string
  readonly documentNamespace: string
  readonly creationInfo: {
    readonly created: string
    readonly creators: readonly string[]
  }
  readonly packages: readonly SpdxPackage[]
  readonly relationships: readonly SpdxRelationship[]
}

export interface SbomDiagnostic {
  readonly severity: 'info' | 'warning'
  readonly code: string
  readonly message: string
  readonly project: string
  readonly file?: string | undefined
}

export interface SbomSummary {
  readonly selectedProjects: number
  readonly ecosystems: readonly Ecosystem[]
  readonly inputs: ReadonlyArray<'lockfile' | 'manifest'>
  readonly components: number
  readonly edges: number
}

import type { DepsDevEnrichOptions } from './api/goog/deps.mts'

export interface GenerateSbomOptions {
  readonly format?: SbomFormat | undefined
  readonly specVersion?: CycloneDxSpecVersion | undefined
  readonly scope?: SbomScope | undefined
  readonly includeDev?: boolean | undefined
  readonly deterministic?: boolean | undefined
  readonly ecosystems?: readonly Ecosystem[] | undefined
  readonly enrich?: boolean | undefined
  readonly enrichOptions?: DepsDevEnrichOptions | undefined
  readonly signal?: AbortSignal | undefined
}

export interface CycloneDxSbomResult {
  readonly format: 'cyclonedx'
  readonly document: CycloneDxDocument
  readonly diagnostics: readonly SbomDiagnostic[]
  readonly summary: SbomSummary
}

export interface SpdxSbomResult {
  readonly format: 'spdx'
  readonly document: SpdxDocument
  readonly diagnostics: readonly SbomDiagnostic[]
  readonly summary: SbomSummary
}

export type SbomResult = CycloneDxSbomResult | SpdxSbomResult

export interface ParsedEcosystemResult {
  readonly ecosystem: Ecosystem
  readonly inputKind: 'lockfile' | 'manifest'
  readonly sourceFile: string
  readonly rootComponent?: BomComponent | undefined
  readonly components: readonly BomComponent[]
  readonly dependencies: readonly BomDependency[]
}

export interface SbomCapabilities {
  readonly tool: { readonly name: string; readonly version: string }
  readonly formats: readonly SbomFormat[]
  readonly cycloneDxSpecVersions: readonly CycloneDxSpecVersion[]
  readonly ecosystems: readonly Ecosystem[]
}
