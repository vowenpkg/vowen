import { parseDocument } from 'yaml'

import { isActionsCommitDigest, parseActionsLockKey } from './refs.mts'
import type {
  ActionsLock,
  ActionsLockDependency,
  ActionsLockVersion,
} from './types.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const supportedVersions = new Set(['v0.0.2', 'v0.0.3'])
const maximumLockBytes = 8 * 1024 * 1024
const maximumDependencies = 50_000

export function parseActionsLock(
  source: string,
  homeHostname: string,
): ActionsLock {
  if (!homeHostname || homeHostname !== 'github.com') {
    throw new Error(
      `unsupported actions.lock home hostname ${JSON.stringify(homeHostname)}`,
    )
  }
  if (Buffer.byteLength(source, 'utf8') > maximumLockBytes) {
    throw new Error(
      `actions.lock exceeds the ${maximumLockBytes}-byte size limit`,
    )
  }
  const document = parseDocument(source, {
    uniqueKeys: true,
    strict: true,
    version: '1.2',
  })
  if (document.errors.length > 0) {
    throw new Error(
      `invalid actions.lock YAML: ${document.errors.map(error => error.message).join('; ')}`,
    )
  }
  const value: unknown = document.toJS()
  const root = record(value, 'lockfile')
  onlyKeys(root, ['version', 'workflows', 'dependencies'], 'lockfile')
  const version = stringField(root['version'], 'version')
  if (version === 'v0.0.1') {
    throw new Error(
      'actions.lock version v0.0.1 is not supported; convert it with gh actions-lock',
    )
  }
  if (!supportedVersions.has(version)) {
    throw new Error(
      `unsupported actions.lock version ${JSON.stringify(version)}`,
    )
  }
  const workflows = parseWorkflows(root['workflows'])
  const dependencies = parseDependencies(
    root['dependencies'],
    version as ActionsLockVersion,
    homeHostname,
  )
  validateGraph(workflows, dependencies)
  return { version: version as ActionsLockVersion, workflows, dependencies }
}

function parseWorkflows(value: unknown): Map<string, readonly string[]> {
  const input = record(value, 'workflows')
  const workflows = new Map<string, readonly string[]>()
  for (const [path, refs] of Object.entries(input)) {
    const normalizedPath = normalizePath(path)
    const segments = normalizedPath.split('/')
    if (
      path !== normalizedPath ||
      !normalizedPath.startsWith('.github/workflows/') ||
      (!normalizedPath.endsWith('.yml') && !normalizedPath.endsWith('.yaml')) ||
      /[\s\u0000-\u001f]/.test(normalizedPath) ||
      segments.some(segment => !segment || segment === '.' || segment === '..')
    ) {
      throw new Error(`invalid workflow path ${JSON.stringify(path)}`)
    }
    if (!Array.isArray(refs) || refs.some(ref => typeof ref !== 'string')) {
      throw new Error(
        `workflow ${JSON.stringify(path)} must map to a list of dependency keys`,
      )
    }
    workflows.set(
      path,
      (refs as string[]).map(ref =>
        canonicalDependencyKey(ref, `workflow ${JSON.stringify(path)}`),
      ),
    )
  }
  return workflows
}

function parseDependencies(
  value: unknown,
  version: ActionsLockVersion,
  homeHostname: string,
): Map<string, ActionsLockDependency> {
  const input = record(value, 'dependencies')
  if (Object.keys(input).length > maximumDependencies) {
    throw new Error(
      `actions.lock exceeds the ${maximumDependencies}-dependency limit`,
    )
  }
  const dependencies = new Map<string, ActionsLockDependency>()
  for (const [key, raw] of Object.entries(input)) {
    const parsedKey = parseActionsLockKey(key)
    if (parsedKey.kind === 'invalid') {
      throw new Error(
        `invalid dependency key ${JSON.stringify(key)}: ${parsedKey.reason}`,
      )
    }
    const canonicalKey = parsedKey.key!
    if (dependencies.has(canonicalKey)) {
      throw new Error(
        `duplicate dependency key ${JSON.stringify(canonicalKey)}`,
      )
    }
    const item = record(raw, `dependency ${JSON.stringify(key)}`)
    onlyKeys(
      item,
      ['hostname', 'ref', 'commit', 'owner_id', 'repo_id', 'uses'],
      `dependency ${JSON.stringify(key)}`,
    )
    const ref = stringField(item['ref'], `${key}.ref`)
    const commit = stringField(item['commit'], `${key}.commit`)
    if (!isActionsCommitDigest(commit)) {
      throw new Error(
        `dependency ${JSON.stringify(key)} has an invalid commit digest`,
      )
    }
    const ownerId = positiveSafeInteger(item['owner_id'], `${key}.owner_id`)
    const repositoryId = positiveSafeInteger(item['repo_id'], `${key}.repo_id`)
    const hostname =
      item['hostname'] === undefined
        ? version === 'v0.0.3'
          ? homeHostname
          : 'github.com'
        : stringField(item['hostname'], `${key}.hostname`)
    if (version === 'v0.0.2' && item['hostname'] !== undefined) {
      throw new Error(
        `dependency ${JSON.stringify(key)} cannot set hostname in v0.0.2`,
      )
    }
    if (hostname.length === 0 || /[\s/@?#]/.test(hostname)) {
      throw new Error(
        `dependency ${JSON.stringify(key)} has an invalid hostname`,
      )
    }
    if (hostname !== homeHostname) {
      throw new Error(
        `dependency ${JSON.stringify(key)} uses unsupported hostname ${JSON.stringify(hostname)}`,
      )
    }
    const uses =
      item['uses'] === undefined
        ? []
        : stringList(item['uses'], `${key}.uses`).map(child =>
            canonicalDependencyKey(child, `${key}.uses`),
          )
    dependencies.set(canonicalKey, {
      key: canonicalKey,
      owner: parsedKey.owner!,
      repository: parsedKey.repository!,
      ref,
      commit,
      hostname,
      ownerId,
      repositoryId,
      uses,
    })
  }
  return dependencies
}

function canonicalDependencyKey(key: string, parent: string): string {
  const parsed = parseActionsLockKey(key)
  if (parsed.kind === 'invalid') {
    throw new Error(
      `${parent} contains invalid dependency key ${JSON.stringify(key)}: ${parsed.reason}`,
    )
  }
  return parsed.key!
}

function validateGraph(
  workflows: ReadonlyMap<string, readonly string[]>,
  dependencies: ReadonlyMap<string, ActionsLockDependency>,
): void {
  for (const [workflow, keys] of workflows) {
    for (const key of keys) {
      assertDependencyKey(
        key,
        dependencies,
        `workflow ${JSON.stringify(workflow)}`,
      )
    }
  }
  for (const dependency of dependencies.values()) {
    for (const key of dependency.uses) {
      assertDependencyKey(
        key,
        dependencies,
        `dependency ${JSON.stringify(dependency.key)}`,
      )
    }
  }
  const active = new Set<string>()
  const complete = new Set<string>()
  for (const root of dependencies.keys()) {
    if (complete.has(root)) {
      continue
    }
    const pending: Array<{ key: string; exit: boolean }> = [
      { key: root, exit: false },
    ]
    while (pending.length > 0) {
      const current = pending.pop()!
      if (current.exit) {
        active.delete(current.key)
        complete.add(current.key)
        continue
      }
      if (active.has(current.key)) {
        throw new Error(
          `actions.lock dependency cycle includes ${JSON.stringify(current.key)}`,
        )
      }
      if (complete.has(current.key)) {
        continue
      }
      active.add(current.key)
      pending.push({ key: current.key, exit: true })
      const children = dependencies.get(current.key)!.uses
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push({ key: children[index]!, exit: false })
      }
    }
  }
}

function assertDependencyKey(
  key: string,
  dependencies: ReadonlyMap<string, ActionsLockDependency>,
  parent: string,
): void {
  const parsed = parseActionsLockKey(key)
  if (parsed.kind === 'invalid') {
    throw new Error(
      `${parent} contains invalid dependency key ${JSON.stringify(key)}`,
    )
  }
  if (!dependencies.has(key)) {
    throw new Error(
      `${parent} references missing dependency ${JSON.stringify(key)}`,
    )
  }
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`${name} must be a list of strings`)
  }
  return value as string[]
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${name} must be a mapping`)
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${name} must be a plain mapping`)
  }
  return value as Record<string, unknown>
}

function stringField(value: unknown, name: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    throw new Error(`${name} must be a non-empty trimmed string`)
  }
  return value
}

function positiveSafeInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer`)
  }
  return value
}

function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  name: string,
): void {
  const keys = Object.keys(value)
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index]!
    if (!allowed.includes(key)) {
      throw new Error(`${name} has unsupported field ${JSON.stringify(key)}`)
    }
  }
}
