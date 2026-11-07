/*
 * @file Keep `gh`'s host registry from being left EMPTY by a scope refresh.
 *
 *   `gh auth refresh` rewrites `~/.config/gh/hosts.yml` in place. Interrupt it
 *   mid-write — a closed browser tab, a Ctrl-C, a device code that expires
 *   while the file is open — and the file is left holding `{}`. gh then
 *   reports "You are not logged into any GitHub hosts" even though the token
 *   itself is still sitting in the OS keyring, untouched and valid.
 *
 *   That failure lies about its cause. A perfectly good keychain entry reads
 *   as a broken keychain entry, and the obvious next move is to go looking for
 *   a keychain ACL problem that was never there. So the fix is not to explain
 *   it better: it is to make the wipe not survive.
 *
 *   The shape is snapshot / verify / restore. gh owns the write, so this
 *   cannot make gh's write atomic; what it can do is hold the previous bytes,
 *   look at the file afterwards, and put the bytes back when the host entry
 *   the caller named is gone. The put-back IS atomic — a temp file in the same
 *   directory followed by a rename — so a crash during the RESTORE cannot
 *   leave a third, worse state behind.
 *
 *   Nothing here reads, logs, or copies a token. hosts.yml carries the host
 *   and user names; with keyring storage the secret lives in the OS keychain,
 *   and the restore moves whole bytes without inspecting them.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

/**
 * The host every keel gh flow authenticates against.
 */
export const GH_DEFAULT_HOST = 'github.com'

/**
 * Gh's config directory, honoring `GH_CONFIG_DIR` the way gh itself does.
 *
 * Env-injectable rather than read off `process.env` directly so a test points
 * the whole module at a scratch directory instead of the operator's real
 * config.
 */
export function ghConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['GH_CONFIG_DIR']
  if (override) {
    return override
  }
  const xdg = env['XDG_CONFIG_HOME']
  return xdg ? path.join(xdg, 'gh') : path.join(os.homedir(), '.config', 'gh')
}

/**
 * The path to gh's host registry.
 */
export function ghHostsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(ghConfigDir(env), 'hosts.yml')
}

/**
 * Whether `text` still registers `host`. Pure, so the wipe detector is
 * checkable without a `gh install` or a real config directory.
 *
 * Answers false for every shape a wiped file takes: empty, whitespace, the
 * `{}` gh leaves behind, and YAML's `null`. Otherwise it wants a TOP-LEVEL
 * key naming the host — a host that appears only as an indented value (an
 * `oauth_token` comment, a `git_protocol` line) is not a registration, and
 * accepting one would read a half-written file as intact.
 */
export function hostsTextHasHost(
  text: string | undefined,
  options?: { host?: string | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as { host?: string | undefined }
  const host = opts.host ?? GH_DEFAULT_HOST
  if (text === undefined) {
    return false
  }
  const trimmed = text.trim()
  if (!trimmed || trimmed === '{}' || trimmed === 'null' || trimmed === '~') {
    return false
  }
  const lines = trimmed.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    // A top-level key starts in column zero. Anything indented belongs to a
    // host block rather than declaring one.
    if (line.startsWith(' ') || line.startsWith('\t') || line.startsWith('#')) {
      continue
    }
    const colon = line.indexOf(':')
    if (colon < 0) {
      continue
    }
    // ^['"]  one leading quote, if there is one
    // ['"]$  one trailing quote, if there is one
    // YAML lets a mapping key be bare, single-quoted, or double-quoted, and
    // all three spellings name the same host.
    const unquote = /^['"]|['"]$/g
    if (line.slice(0, colon).trim().replace(unquote, '') === host) {
      return true
    }
  }
  return false
}

/**
 * The current bytes of gh's host registry, or undefined when there is no file
 * (or it cannot be read). Undefined is the honest answer for "there was
 * nothing to preserve": a caller must not restore a file that never existed.
 */
export function readGhHosts(
  options?: { filePath?: string | undefined } | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as {
    filePath?: string | undefined
  }
  try {
    return readFileSync(opts.filePath ?? ghHostsPath(), 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Write `text` to `filePath` so a reader sees either the old bytes or the new
 * ones, never a partial file.
 *
 * Temp file in the SAME directory, then rename: a rename within one filesystem
 * is atomic, and a temp file on another device would degrade the rename into a
 * copy and lose that. The temp name carries the pid so two concurrent sessions
 * cannot collide on it. Permissions are 0o600 — this file names accounts.
 */
export function writeGhHostsAtomic(filePath: string, text: string): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.hosts.yml.${process.pid}.tmp`)
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, filePath)
  } catch (e) {
    // A failed rename leaves the temp file behind; a leftover dotfile in gh's
    // config dir is noise at best and a confusing half-config at worst.
    safeDeleteSync(temp)
    throw e
  }
}

/**
 * Put `before` back when the host registry lost `host` since it was taken.
 *
 * Answers true only when a restore actually happened, so a caller can say so
 * out loud: a silent repair of this teaches nobody that the refresh is what
 * broke it. Answers false when there was nothing to restore (no snapshot, or
 * the snapshot was itself already wiped) and when the file is intact.
 */
export function restoreGhHostsWhenWiped(config: {
  before: string | undefined
  filePath?: string | undefined
  host?: string | undefined
}): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  const filePath = cfg.filePath ?? ghHostsPath()
  const host = cfg.host ?? GH_DEFAULT_HOST
  // Nothing worth restoring. A snapshot that never had the host in it is not
  // a repair kit, it is the same wipe one step earlier.
  if (!hostsTextHasHost(cfg.before, { host })) {
    return false
  }
  if (hostsTextHasHost(readGhHosts({ filePath }), { host })) {
    return false
  }
  writeGhHostsAtomic(filePath, cfg.before!)
  return true
}

/**
 * Whether gh's host registry currently registers `host`.
 */
export function ghHostsAreIntact(
  options?:
    | { filePath?: string | undefined; host?: string | undefined }
    | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as {
    filePath?: string | undefined
    host?: string | undefined
  }
  const filePath = opts.filePath ?? ghHostsPath()
  const host = opts.host ?? GH_DEFAULT_HOST
  return (
    existsSync(filePath) &&
    hostsTextHasHost(readGhHosts({ filePath }), { host })
  )
}

/**
 * The operator-facing note for a restore that fired. Pure.
 *
 * Names the cause, because the symptom points somewhere else entirely: the
 * operator sees "not logged into any GitHub hosts" and starts on the keychain.
 */
export function formatHostsRestored(filePath: string): string {
  return (
    `gh:auth: the scope refresh left ${filePath} empty, so the previous host entry was put back. ` +
    'Your keyring token was never touched — the file, not the token, was the problem.'
  )
}
