import { realpathSync } from 'node:fs'
import { contents, atomicWrite, json, sha256 } from './files.mjs'
import { render, select } from './catalog.mjs'
const LOCK = '.vowen/snippets.lock.json'
const CONFIG = '.vowen/config.json'
function validateState(config, lock) {
  if (
    config.schemaVersion !== 1 ||
    !Array.isArray(config.snippets) ||
    lock.schemaVersion !== 1 ||
    !lock.files ||
    typeof lock.files !== 'object'
  ) {
    throw new Error('Unsupported Vowen config or lock')
  }
}
export function plan(root, requested = []) {
  root = realpathSync(root)
  const configBefore = contents(root, CONFIG)
  const lockBefore = contents(root, LOCK)
  const config =
    configBefore === null
      ? { schemaVersion: 1, snippets: [] }
      : JSON.parse(configBefore)
  const lock =
    lockBefore === null
      ? { schemaVersion: 1, files: {} }
      : JSON.parse(lockBefore)
  validateState(config, lock)
  const ids = select([...config.snippets, ...requested]).map(entry => entry.id)
  const { files, sources } = render(ids)
  const changes = []
  const next = { ...lock.files }
  for (const [file, after] of files) {
    const before = contents(root, file)
    const prior = Object.hasOwn(lock.files, file)
      ? lock.files[file]?.sha256
      : undefined
    const conflict =
      before !== null &&
      before !== after &&
      (!prior || sha256(before) !== prior)
    changes.push({
      file,
      before,
      after,
      status: conflict ? 'conflict' : changeStatus(before, after),
    })
    next[file] = { sha256: sha256(after) }
  }
  for (const [file, before, after] of [
    [CONFIG, configBefore, json({ ...config, snippets: ids })],
    [LOCK, lockBefore, json({ schemaVersion: 1, sources, files: next })],
  ]) {
    changes.push({ file, before, after, status: changeStatus(before, after) })
  }
  return { schemaVersion: 1, root, snippets: ids, changes }
}
export function apply(proposal) {
  if (proposal.changes.some(change => change.status === 'conflict')) {
    throw new Error(
      'Local edits conflict with generated files; move them aside or restore the recorded version before applying.',
    )
  }
  // Preflight the entire write set before creating any files.
  for (const change of proposal.changes) {
    if (contents(proposal.root, change.file) !== change.before) {
      throw new Error(`File changed since preview: ${change.file}`)
    }
  }
  const written = []
  for (const change of proposal.changes) {
    if (change.status === 'unchanged') {
      continue
    }
    atomicWrite(proposal.root, change.file, change.after)
    written.push(change.file)
  }
  return written
}
export function summary(proposal) {
  return {
    ...proposal,
    changes: proposal.changes.map(change => ({
      file: change.file,
      status: change.status,
      sha256: sha256(change.after),
      bytes: Buffer.byteLength(change.after),
    })),
  }
}

function changeStatus(before, after) {
  return before === after ? 'unchanged' : before === null ? 'create' : 'update'
}
