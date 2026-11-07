import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import type { ExportConditions } from './package-exports.mts'

export function applyPublicNames(
  map: Record<string, ExportConditions | string>,
  names?: Readonly<Record<string, string>> | undefined,
): void {
  const mappings = Object.entries(names ?? {}).map(([from, to]) => ({
    __proto__: null,
    from: normalizePublicName(from),
    to: normalizePublicName(to),
  }))
  const sources = new Set<string>()
  const targets = new Set<string>()

  function rejectMapping(from: string, to: string, reason: string): never {
    throw new Error(
      'Invalid public export name mapping.\n' +
        'Where: package-exports.config.mts publicNames.\n' +
        `Saw: ${from} -> ${to} (${reason}); wanted unique existing sources and unused public names.\n` +
        'Fix: use one exact ./subpath per source and target without collisions or traversal.',
    )
  }

  function normalizePublicName(value: string): string {
    const normalized = `./${normalizePath(value)}`
    if (value !== normalized && value !== normalized.replaceAll('/', '\\')) {
      rejectMapping(value, normalized, 'noncanonical subpath')
    }
    return normalized
  }

  function isExactSubpath(value: string): boolean {
    if (!value.startsWith('./') || /[*%?#\u0000-\u0020]/u.test(value)) {
      return false
    }
    return value
      .slice(2)
      .split('/')
      .every(
        segment =>
          segment !== '' &&
          segment !== '.' &&
          segment !== '..' &&
          segment !== 'node_modules',
      )
  }

  for (const { from, to } of mappings) {
    if (!isExactSubpath(from) || !isExactSubpath(to)) {
      rejectMapping(from, to, 'invalid subpath')
    }
    if (!Object.hasOwn(map, from)) {
      rejectMapping(from, to, 'missing source')
    }
    if (Object.hasOwn(map, to)) {
      rejectMapping(from, to, 'occupied target')
    }
    if (sources.has(from) || targets.has(to)) {
      rejectMapping(from, to, 'duplicate source or target')
    }
    sources.add(from)
    targets.add(to)
  }

  for (const { from, to } of mappings) {
    map[to] = map[from]!
    delete map[from]
  }
}
