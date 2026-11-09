/**
 * @file Shared helper for keel markdown rules: detect whether the lint is
 *   running inside keel itself, in which case the rule should
 *   bail. The custom rules in this directory exist to protect PUBLIC keel
 *   consumers from leaking internal scaffolding; keel referencing itself
 *   in its own docs is the canonical case and must not trigger. Detection
 *   prefers explicit env override (CI sets KEEL_KEEL_REPO_NAME) then falls
 *   back to checking the cwd's basename and git remote.
 */

// Markdownlint-cli2 calls isInsideKeel() synchronously at rule init; an
// async spawn would require the rule loader to await, which markdownlint-cli2
// doesnt support.
// oxlint-disable-next-line keel/prefer-async-spawn -- markdownlint-cli2 calls
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

// Repository identity stays fixed for one markdownlint invocation.
const keelByCwd = new Map<string, boolean>()

export function isInsideKeel() {
  const envName = process.env['KEEL_KEEL_REPO_NAME']
  if (envName) {
    return envName === 'keel'
  }
  const cwd = process.cwd()
  if (path.basename(cwd) === 'keel') {
    return true
  }
  const cached = keelByCwd.get(cwd)
  if (cached !== undefined) {
    return cached
  }
  // Fallback: probe the git remote URL. Tolerates renamed local
  // checkout dirs (`~/projects/vowen/` would still match).
  // spawnSync (not execSync) — array args, no shell interpolation.
  // This file is loaded by markdownlint-cli2 as a regular ESM module,
  // not bundled, so we cant pull in Vowen runtime helpers/spawn —
  // node:child_process spawnSync is the canonical fallback.
  const r = spawnSync('git', ['config', '--get', 'remote.origin.url'], {
    cwd,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (r.status !== 0 || !r.stdout) {
    keelByCwd.set(cwd, false)
    return false
  }
  const remote = r.stdout.toString().trim()
  const inside = /[/:]keel(?:\.git)?$/.test(remote)
  keelByCwd.set(cwd, inside)
  return inside
}
