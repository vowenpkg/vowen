/**
 * @file Core types, ecosystem constants, errors, and Result helpers for
 *   `@vowen/purl`.
 */

export const PURL_TYPE = {
  ALPM: 'alpm',
  APK: 'apk',
  BITBUCKET: 'bitbucket',
  CARGO: 'cargo',
  CHROME: 'chrome',
  COCOAPODS: 'cocoapods',
  COMPOSER: 'composer',
  CONAN: 'conan',
  CONDA: 'conda',
  CRAN: 'cran',
  DEB: 'deb',
  DOCKER: 'docker',
  GEM: 'gem',
  GENERIC: 'generic',
  GITHUB: 'github',
  GOLANG: 'golang',
  HACKAGE: 'hackage',
  HEX: 'hex',
  HUGGINGFACE: 'huggingface',
  MAVEN: 'maven',
  MLFLOW: 'mlflow',
  NPM: 'npm',
  NUGET: 'nuget',
  OCI: 'oci',
  PUB: 'pub',
  PYPI: 'pypi',
  QPKG: 'qpkg',
  RPM: 'rpm',
  SWID: 'swid',
  SWIFT: 'swift',
  VCS: 'vcs',
  VSCODE: 'vscode',
} as const

export type PurlTypeSlug = (typeof PURL_TYPE)[keyof typeof PURL_TYPE]

export const PurlQualifierNames = {
  ARCH: 'arch',
  CHECKSUM: 'checksum',
  CLASSIFIER: 'classifier',
  DISTRO: 'distro',
  DOWNLOAD_URL: 'download_url',
  EPOCH: 'epoch',
  FILE_NAME: 'file_name',
  REPOSITORY_URL: 'repository_url',
  SUBDIR: 'subdir',
  TAG: 'tag',
  TYPE: 'type',
  UPSTREAM: 'upstream',
  VCS_URL: 'vcs_url',
  VERS: 'vers',
} as const

export type QualifiersObject = Record<string, string>
export type QualifiersInput =
  | QualifiersObject
  | URLSearchParams
  | ReadonlyMap<string, string>
  | undefined

export interface PackageURLObject {
  readonly type: string
  readonly namespace?: string | undefined
  readonly name: string
  readonly version?: string | undefined
  readonly qualifiers?: QualifiersObject | undefined
  readonly subpath?: string | undefined
}

export interface ParsedPurlComponents {
  readonly type: string
  readonly namespace: string | undefined
  readonly name: string
  readonly version: string | undefined
  readonly qualifiers: QualifiersObject | undefined
  readonly subpath: string | undefined
}

export class PurlError extends Error {
  readonly code: string
  constructor(message: string, code = 'PURL_INVALID') {
    super(message.toLowerCase())
    this.name = 'PurlError'
    this.code = code
  }
}

export class PurlInjectionError extends PurlError {
  readonly charCode: number
  constructor(message: string, charCode: number) {
    super(message, 'PURL_INJECTION')
    this.name = 'PurlInjectionError'
    this.charCode = charCode
  }
}

export type Ok<T> = { readonly ok: true; readonly value: T }
export type Err<E = PurlError> = { readonly ok: false; readonly error: E }
export type PurlResult<T, E = PurlError> = Ok<T> | Err<E>

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value }
}

export function err<E = PurlError>(error: E): Err<E> {
  return { ok: false, error }
}
