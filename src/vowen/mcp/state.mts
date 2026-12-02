import {
  mkdirSync,
  lstatSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  linkSync,
  unlinkSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { storagePaths } from '../../../packages/pasta/src/storage-paths.mts'

export const LIFECYCLE_STATUS = Object.freeze({
  ACTIVE: 'active',
  ARCHIVED: 'archived',
  REMOVED: 'removed',
})

export const USAGE_EVENT_KIND = Object.freeze({
  SUGGESTED: 'suggested',
  INSPECTED: 'inspected',
  PREVIEWED: 'previewed',
  COPIED: 'copied',
  ...LIFECYCLE_STATUS,
})

const LIFECYCLE_STATUS_SET = new Set(Object.values(LIFECYCLE_STATUS))
const COUNTER_EVENT_KINDS = new Set([
  USAGE_EVENT_KIND.SUGGESTED,
  USAGE_EVENT_KIND.INSPECTED,
  USAGE_EVENT_KIND.PREVIEWED,
  USAGE_EVENT_KIND.COPIED,
])
const VALID_EVENT_KINDS = new Set(Object.values(USAGE_EVENT_KIND))

export function applyUsageEvent(
  stats = {
    suggested: 0,
    inspected: 0,
    previewed: 0,
    copied: 0,
  },
  event,
) {
  if (LIFECYCLE_STATUS_SET.has(event.kind)) {
    stats.status = event.kind
    stats.statusAt = event.at
    stats.copiesSinceStatus = 0
  } else if (COUNTER_EVENT_KINDS.has(event.kind)) {
    stats[event.kind]++
    if (event.kind === USAGE_EVENT_KIND.COPIED) {
      stats.lastUsedAt = event.at
      stats.copiesSinceStatus = (stats.copiesSinceStatus ?? 0) + 1
    }
  }
  return stats
}

export function stateStore(
  home = process.env.VOWEN_HOME || path.join(os.homedir(), '.vowen'),
  now = () => Date.now(),
) {
  const locations = storagePaths({ root: path.resolve(home) })
  const directory = path.join(locations.state, 'mcp')
  function privateDirectory(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) {
      throw new Error('Vowen state must be a real directory')
    }
    chmodSync(dir, 0o700)
  }
  privateDirectory(locations.root)
  privateDirectory(locations.state)
  privateDirectory(directory)
  function publish(file, data) {
    const temp = path.join(directory, '.' + randomUUID() + '.tmp')
    writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    try {
      linkSync(temp, file)
    } finally {
      unlinkSync(temp)
    }
  }
  const start = path.join(directory, 'started.json')
  try {
    publish(start, { startedAt: now() })
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
  }
  if (!lstatSync(start).isFile() || lstatSync(start).isSymbolicLink()) {
    throw new Error('Invalid Vowen tracking metadata')
  }
  const { startedAt } = JSON.parse(readFileSync(start, 'utf8'))
  if (!Number.isFinite(startedAt)) {
    throw new Error('Invalid tracking start time')
  }
  return {
    directory,
    startedAt,
    record(id, kind, eventId) {
      if (!VALID_EVENT_KINDS.has(kind)) {
        throw new Error('Invalid usage event')
      }
      // No prompts, repository paths, file contents, credentials or client identifiers are stored.
      const key = eventId
        ? createHash('sha256')
            .update(JSON.stringify([id, kind, eventId]))
            .digest('hex')
        : randomUUID()
      const event = {
        id,
        kind,
        at: now(),
        order: process.hrtime.bigint().toString(),
      }
      try {
        publish(path.join(directory, key + '.json'), event)
      } catch (error) {
        if (error.code !== 'EEXIST') {
          throw error
        }
        return false
      }
      return true
    },
    listEvents() {
      return readdirSync(directory)
        .filter(
          f =>
            f !== 'started.json' &&
            /^(?:[a-f0-9-]{36}|[a-f0-9]{64})\.json$/.test(f),
        )
        .map(file => {
          const full = path.join(directory, file)
          if (!lstatSync(full).isFile() || lstatSync(full).isSymbolicLink()) {
            throw new Error('Invalid usage file')
          }
          return {
            eventId: file.slice(0, -'.json'.length),
            ...JSON.parse(readFileSync(full, 'utf8')),
          }
        })
        .toSorted(
          (a, b) =>
            a.at - b.at ||
            (BigInt(a.order ?? 0) < BigInt(b.order ?? 0) ? -1 : 1),
        )
    },
    stats() {
      const records = new Map()
      for (const event of this.listEvents()) {
        records.set(event.id, applyUsageEvent(records.get(event.id), event))
      }
      return records
    },
  }
}
