import { readFileSync } from 'node:fs'

export interface RosterView {
  readonly names: ReadonlySet<string>
  readonly owners: ReadonlyMap<string, string>
}

export function loadCascadeRoster(file: string): RosterView {
  const names = new Set<string>()
  const owners = new Map<string, string>()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      repos?:
        | Array<{ name?: string | undefined; owner?: string | undefined }>
        | undefined
    }
    for (const entry of parsed.repos ?? []) {
      if (typeof entry.name !== 'string') {
        continue
      }
      names.add(entry.name)
      if (typeof entry.owner === 'string') {
        owners.set(entry.name, entry.owner)
      }
    }
  } catch {
    // The driver refuses an empty roster before any member write.
  }
  return { names, owners }
}
