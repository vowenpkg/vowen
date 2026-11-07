/*
 * @file Which paths are cascade-owned mirrors, answered from the ownership
 *   registry and from writability.
 *
 *   Separate from `mirror-lock.mts` on purpose. That module is the chmod half,
 *   node:-only, and the dep-0 bootstrap bundle imports `lockFileReadonlySync`
 *   from it. The bundle runs on a bare clone with no `node_modules`, so
 *   anything it can reach must resolve without one. When the registry reader
 *   lived beside the lock helpers, its `@fleet/lib-stable` import came
 *   along through rolldown's whole-module pull and the bundle began importing a
 *   package that is not installed yet - every member's CI failed at
 *   `setup-and-install` with ERR_MODULE_NOT_FOUND before a byte was fetched.
 */

import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../../paths.mts'

/**
 * The keel registry's `locked` set, read once.
 *
 * Undefined in a member repo, which carries no manifest - there the writability
 * signal stands alone.
 */
let declaredMirrors: Set<string> | undefined

function readDeclaredMirrors(): Set<string> {
  const out = new Set<string>()
  const manifest = path.join(
    REPO_ROOT,
    'scripts',
    'repo',
    'commit-cascade',
    'manifest',
    'keel-files.json',
  )
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
    const files =
      typeof parsed === 'object' && parsed !== null
        ? Reflect.get(parsed, 'files')
        : undefined
    if (typeof files !== 'object' || files === null) {
      return out
    }
    for (const { 0: key, 1: value } of Object.entries(files)) {
      if (
        typeof value === 'object' &&
        value !== null &&
        Reflect.get(value, 'locked') === true
      ) {
        out.add(normalizePath(key))
      }
    }
  } catch {
    // A member repo has no manifest, which is the documented case.
  }
  return out
}

/**
 * True when the ownership registry declares `filePath` a locked mirror.
 *
 * Repo-relative keys, so an absolute path is reduced against the repo root
 * before lookup. Any read failure answers false and leaves the caller on the
 * writability signal.
 */
export function isDeclaredMirror(filePath: string): boolean {
  if (declaredMirrors === undefined) {
    declaredMirrors = readDeclaredMirrors()
  }
  if (!declaredMirrors.size) {
    return false
  }
  const rel = normalizePath(path.relative(REPO_ROOT, path.resolve(filePath)))
  return rel !== '' && !rel.startsWith('..') && declaredMirrors.has(rel)
}

/**
 * True when `filePath` is a cascade-owned mirror.
 *
 * The cascade chmods these read-only, so a finding in one has no fix an
 * operator can apply - the write is refused, and editing it anyway forks the
 * file from its source. Gating both copies reported every finding twice.
 *
 * Keyed on WRITABILITY rather than a path list, so the signal also holds in a
 * member repo, where no cascade manifest exists and the mirror is the only copy
 * on disk.
 *
 * Writability alone is not enough IN THE KEEL, where the registry also
 * declares which paths are mirrors. The two disagree: of 87 locked files, 80
 * are read-only on disk and 7 are writable, so a chmod that never landed or was
 * undone by an editor turned a mirror back into a scanned file. The declaration
 * is the authority when it exists; writability remains the answer where it does
 * not.
 *
 * A MISSING file is not a mirror: a path can arrive from a diff naming
 * something already deleted, and answering true would drop it from the scope
 * instead of letting the caller handle the absence.
 */
export function isReadOnlyMirror(filePath: string): boolean {
  if (!existsSync(filePath)) {
    return false
  }
  if (isDeclaredMirror(filePath)) {
    return true
  }
  try {
    accessSync(filePath, constants.W_OK)
    return false
  } catch {
    return true
  }
}
