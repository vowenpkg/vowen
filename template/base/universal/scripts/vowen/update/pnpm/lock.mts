import { readFileSync } from 'node:fs'
import { parseAllDocuments } from 'yaml'
import { isObject } from '@fleet/lib-stable/objects/predicates'

export interface PnpmManagerLock {
  specifier: string
  version: string
}

function parseManagerSelection(selection: unknown): PnpmManagerLock {
  if (
    !isObject(selection) ||
    typeof selection['specifier'] !== 'string' ||
    !selection['specifier'].trim() ||
    typeof selection['version'] !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(selection['version'])
  ) {
    throw new Error(
      'Invalid pnpm manager selection in pnpm-lock.yaml; expected one specifier and exact version. Run pnpm run update:pnpm.',
    )
  }
  const result = {
    __proto__: null,
    specifier: selection['specifier'],
    version: selection['version'],
  }
  return result
}

export function inspectPnpmLock(text: string): {
  application: string[]
  manager: PnpmManagerLock | undefined
} {
  let manager: PnpmManagerLock | undefined
  let previousEnd = 0
  const application: string[] = []
  for (const document of parseAllDocuments(text)) {
    if (document.errors.length) {
      throw document.errors[0]
    }
    const end = document.range![2]
    const source = text.slice(previousEnd, end)
    previousEnd = end
    const value: unknown = document.toJSON()
    const importers = isObject(value) ? value['importers'] : undefined
    const root = isObject(importers) ? importers['.'] : undefined
    const dependencies = isObject(root)
      ? root['packageManagerDependencies']
      : undefined
    if (dependencies !== undefined && !isObject(dependencies)) {
      throw new Error(
        'Invalid packageManagerDependencies in pnpm-lock.yaml; expected a dependency mapping. Run pnpm run update:pnpm.',
      )
    }
    if (!isObject(dependencies) || !Object.hasOwn(dependencies, 'pnpm')) {
      application.push(source.replace(/^---[ \t]*\r?\n/, ''))
      continue
    }
    if (manager) {
      throw new Error(
        'Invalid pnpm manager selection in pnpm-lock.yaml; expected one specifier and exact version. Run pnpm run update:pnpm.',
      )
    }
    manager = parseManagerSelection(dependencies['pnpm'])
  }
  return { application, manager }
}

export function readPnpmManagerLock(
  lockPath: string,
): PnpmManagerLock | undefined {
  let text: string
  try {
    text = readFileSync(lockPath, 'utf8')
  } catch (error) {
    if (isObject(error) && error['code'] === 'ENOENT') {
      return undefined
    }
    throw error
  }
  return inspectPnpmLock(text).manager
}
