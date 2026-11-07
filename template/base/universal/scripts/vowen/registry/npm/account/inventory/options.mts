import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../../../../paths.mts'
import type { AccountInventory } from './read.mts'
import {
  compareInventorySnapshots,
  createInventorySnapshot,
  parseInventorySnapshot,
} from './snapshot.mts'
import type { InventoryPageChange, InventorySnapshot } from './snapshot.mts'
import { safeDelete } from '@fleet/lib-stable/fs/safe'

export interface InventoryOptions {
  compare?: string | undefined
  json?: boolean | undefined
  snapshot?: string | undefined
}

export function parseInventoryOptions(args: string[]): InventoryOptions {
  const options: InventoryOptions = { json: false }
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (flag === '--json') {
      options.json = true
    } else if (flag === '--compare' || flag === '--snapshot') {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error(
          'Missing npm snapshot path. Supply a path after the option.',
        )
      }
      options[flag === '--snapshot' ? 'snapshot' : 'compare'] = value
      index += 1
    } else {
      throw new Error(
        'Unknown npm inventory option. Run npm:inventory --help for supported options.',
      )
    }
  }
  return options
}

export async function writeInventorySnapshot(
  file: string,
  snapshot: InventorySnapshot,
  options?: { checkout?: string | undefined } | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as typeof options
  const destination = path.resolve(file)
  const parent = await fs.realpath(path.dirname(destination))
  const root = await fs.realpath(opts?.checkout ?? REPO_ROOT)
  const relative = normalizePath(path.relative(root, parent))
  if (
    relative === '' ||
    (!relative.startsWith('../') &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  ) {
    throw new Error(
      'npm snapshot destination is inside the checkout. Choose an existing directory outside the checkout.',
    )
  }
  const target = path.join(parent, path.basename(destination))
  const temporary = path.join(
    parent,
    `.npm-inventory-${crypto.randomUUID()}.tmp`,
  )
  const content = JSON.stringify(parseInventorySnapshot(snapshot), undefined, 2)
  try {
    await fs.writeFile(temporary, `${content}\n`, { flag: 'wx', mode: 0o600 })
    await fs.rename(temporary, target)
  } finally {
    await safeDelete(temporary)
  }
}

export async function runInventorySnapshotOptions(
  inventory: AccountInventory,
  config: InventoryOptions,
): Promise<InventoryPageChange[] | undefined> {
  const opts = { __proto__: null, ...config } as typeof config
  if (!opts.compare && !opts.snapshot) {
    return undefined
  }
  const snapshot = createInventorySnapshot(inventory)
  const changes = opts.compare
    ? compareInventorySnapshots(
        JSON.parse(await fs.readFile(opts.compare, 'utf8')),
        snapshot,
      )
    : undefined
  if (opts.snapshot) {
    await writeInventorySnapshot(opts.snapshot, snapshot)
  }
  return changes
}
