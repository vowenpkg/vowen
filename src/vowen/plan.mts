import { repositoryScripts } from './repo-scripts.mts'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { contents, atomicWrite, json, sha256, stat } from './files.mts'
import { render, select } from './catalog.mts'
import { parseConfig } from './config.mts'
import { resolveRepositoryContext } from './context.mts'
const LOCK = '.vowen/snippets.lock.json'
const CONFIG = '.vowen/config.json'
function validateState(config, lock) {
  parseConfig(config)
  if (
    lock.schemaVersion !== 1 ||
    !lock.files ||
    typeof lock.files !== 'object' ||
    Array.isArray(lock.files)
  ) {
    throw new Error('Unsupported Vowen config or lock')
  }
}
function permissionStatus(root, file, status, readonly) {
  if (!readonly || status !== 'unchanged') {
    return status
  }
  const info = stat(path.join(root, file))
  return info && (info.mode & 0o222) !== 0 ? 'update' : status
}
export function plan(root, requested = []) {
  root = realpathSync(root)
  const configBefore = contents(root, CONFIG)
  const lockBefore = contents(root, LOCK)
  const config =
    configBefore === null
      ? {
          $schema: './config.schema.json',
          schemaVersion: 2,
          snippets: [],
          contexts: [],
        }
      : JSON.parse(configBefore)
  const lock =
    lockBefore === null
      ? { schemaVersion: 1, files: {} }
      : JSON.parse(lockBefore)
  validateState(config, lock)
  const ids = select([...config.snippets, ...requested]).map(entry => entry.id)
  const repositoryContext = resolveRepositoryContext({
    ...config,
    snippets: ids,
  })
  const { files, sources } = render(ids, repositoryContext)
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
    const status = permissionStatus(
      root,
      file,
      conflict ? 'conflict' : changeStatus(before, after),
      true,
    )
    changes.push({
      file,
      before,
      after,
      status,
      readonly: true,
    })
    next[file] = { sha256: sha256(after) }
  }
  if (ids.includes('repository/commands')) {
    for (const change of repositoryScripts(root, ids)) {
      changes.push({
        ...change,
        status: changeStatus(change.before, change.after),
      })
    }
  }
  for (const [file, before, after] of [
    [CONFIG, configBefore, json({ ...config, snippets: ids })],
    [LOCK, lockBefore, json({ schemaVersion: 1, sources, files: next })],
  ]) {
    const readonly = file === LOCK
    const status = permissionStatus(
      root,
      file,
      changeStatus(before, after),
      readonly,
    )
    changes.push({
      file,
      before,
      after,
      status,
      ...(readonly ? { readonly: true } : {}),
    })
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
    atomicWrite(
      proposal.root,
      change.file,
      change.after,
      change.readonly ? 0o444 : undefined,
    )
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
