import type { Row } from './schema.mts'

export interface LockstepSelection {
  id?: string | undefined
  mode: 'check' | 'plan' | 'verify'
  offline: boolean
}

export function parseLockstepSelection(
  argv: readonly string[],
): LockstepSelection {
  let id: string | undefined
  let mode: LockstepSelection['mode'] = 'check'
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (argument === '--id' || argument.startsWith('--id=')) {
      const value = argument === '--id' ? argv[++index] : argument.slice(5)
      if (id !== undefined || !value || value.startsWith('-')) {
        throw new Error(
          'Invalid lockstep selection. Where: --id. Wanted one row ID or upstream alias. Fix: supply one exact identifier.',
        )
      }
      id = value
    } else if (argument === '--plan' || argument === '--verify') {
      if (mode !== 'check') {
        throw new Error(
          'Conflicting lockstep modes. Where: arguments. Wanted one mode. Fix: use either --plan or --verify.',
        )
      }
      mode = argument === '--plan' ? 'plan' : 'verify'
    }
  }
  return { id, mode, offline: argv.includes('--offline') }
}

export function selectLockstepRows<T extends { row: Row }>(
  rows: readonly T[],
  id: string | undefined,
): T[] {
  if (id === undefined) {
    return [...rows]
  }
  const exact = rows.filter(entry => entry.row.id === id)
  const selected = exact.length
    ? exact
    : rows.filter(entry => 'upstream' in entry.row && entry.row.upstream === id)
  if (selected.length === 0) {
    throw new Error(
      `Unknown lockstep selection. Where: --id ${id}. Wanted an existing row ID or upstream alias. Fix: inspect the lockstep manifest.`,
    )
  }
  return selected
}
