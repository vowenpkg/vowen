import type { ActionsReference } from './types.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const validName = /^[A-Za-z0-9_.-]+$/
// Digest text is `<algorithm>-<hex>`; each accepted algorithm has a fixed width.
const digestPattern = /^(sha1|sha256)-([a-fA-F0-9]+)$/

export function parseActionReference(raw: string): ActionsReference {
  if (typeof raw !== 'string' || raw.length === 0 || raw.trim() !== raw) {
    return {
      raw,
      kind: 'invalid',
      reason: 'reference must be a non-empty trimmed string',
    }
  }
  const special = parseSpecialReference(raw)
  if (special) {
    return special
  }
  return parseExternalReference(raw)
}

function parseSpecialReference(raw: string): ActionsReference | undefined {
  if (raw.startsWith('${{') && raw.endsWith('}}')) {
    return { raw, kind: 'expression' }
  }
  if (raw.startsWith('$/')) {
    return parseSelfReference(raw)
  }
  if (raw.startsWith('./.github/workflows/')) {
    return parseLocalReusableWorkflow(raw)
  }
  if (raw.startsWith('./') || raw.startsWith('../')) {
    return { raw, kind: 'local', subpath: raw }
  }
  if (raw.startsWith('docker://')) {
    return { raw, kind: 'docker' }
  }
  return undefined
}

function parseLocalReusableWorkflow(raw: string): ActionsReference {
  const subpath = raw.slice(2)
  const normalizedPath = normalizePath(subpath)
  if (
    raw.includes('@') ||
    /[\\\s\u0000-\u001f?#]/.test(raw) ||
    normalizedPath !== subpath ||
    !normalizedPath.startsWith('.github/workflows/') ||
    (!normalizedPath.endsWith('.yml') && !normalizedPath.endsWith('.yaml'))
  ) {
    return {
      raw,
      kind: 'invalid',
      reason:
        'local reusable workflow reference must be a safe workflow YAML path',
    }
  }
  return { raw, kind: 'local-reusable-workflow', subpath }
}

function parseSelfReference(raw: string): ActionsReference {
  const subpath = raw.slice(2)
  const normalizedSubpath = normalizePath(subpath)
  if (
    subpath.length === 0 ||
    raw.includes('@') ||
    /[\\\s\u0000-\u001f?#]/.test(raw) ||
    normalizedSubpath.startsWith('/') ||
    normalizedSubpath
      .split('/')
      .some(part => !part || part === '.' || part === '..')
  ) {
    return {
      raw,
      kind: 'invalid',
      reason:
        'same-repository reference must name a path and must not have a ref',
    }
  }
  return { raw, kind: 'same-repository', subpath }
}

function parseExternalReference(raw: string): ActionsReference {
  const at = raw.lastIndexOf('@')
  if (at <= 0 || at === raw.length - 1) {
    return {
      raw,
      kind: 'invalid',
      reason: 'external reference must include a non-empty @ref',
    }
  }
  const specifier = raw.slice(0, at)
  const ref = raw.slice(at + 1)
  if (
    specifier.includes('@') ||
    /[\\\s\u0000-\u001f?#]/.test(specifier) ||
    /[\\\s\u0000-\u001f?#]/.test(ref)
  ) {
    return {
      raw,
      kind: 'invalid',
      reason: 'reference contains an invalid @ref',
    }
  }
  const normalizedSpecifier = normalizePath(specifier)
  const parts = normalizedSpecifier.split('/')
  if (!isValidRepositoryPath(parts)) {
    return {
      raw,
      kind: 'invalid',
      reason: 'external reference must start with OWNER/REPOSITORY',
    }
  }
  if (!isValidSubpath(parts.slice(2))) {
    return {
      raw,
      kind: 'invalid',
      reason: 'external reference has an invalid subpath',
    }
  }
  const owner = parts[0]!
  const repository = parts[1]!
  const subpath = parts.slice(2).join('/')
  const key = `${owner.toLowerCase()}/${repository.toLowerCase()}@${ref}`
  const workflow = parts
    .slice(2)
    .some(
      (part, index, subparts) =>
        part === '.github' && subparts[index + 1] === 'workflows',
    )
  return {
    raw,
    kind: workflow ? 'reusable-workflow' : 'external-action',
    key,
    owner,
    repository,
    subpath,
    ref,
  }
}

function isValidRepositoryPath(parts: readonly string[]): boolean {
  const { 0: owner, 1: repository } = parts
  return Boolean(
    owner &&
    repository &&
    parts.length >= 2 &&
    validName.test(owner) &&
    validName.test(repository) &&
    owner !== '.' &&
    owner !== '..' &&
    repository !== '.' &&
    repository !== '..',
  )
}

function isValidSubpath(parts: readonly string[]): boolean {
  return !parts.some(
    part =>
      !part ||
      part === '.' ||
      part === '..' ||
      /[\\\s\u0000-\u001f?#]/.test(part),
  )
}

export function isSelfActionReference(raw: string): boolean {
  return parseActionReference(raw).kind === 'same-repository'
}

export function parseActionsLockKey(key: string): ActionsReference {
  const parsed = parseActionReference(key)
  if (parsed.kind !== 'external-action' || parsed.subpath) {
    return {
      raw: key,
      kind: 'invalid',
      reason: 'dependency key must be OWNER/REPOSITORY@REF without a subpath',
    }
  }
  return parsed
}

export function isActionsCommitDigest(value: string): boolean {
  const match = digestPattern.exec(value)
  if (!match) {
    return false
  }
  const [, algorithm, digest] = match
  if (algorithm === 'sha1') {
    return digest!.length === 40
  }
  return digest!.length === 64
}
