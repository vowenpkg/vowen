/**
 * @file Shared helper for vowen markdown rules: detect whether the lint is
 *   running inside vowen itself, in which case the rule should
 *   bail. The custom rules in this directory exist to protect PUBLIC vowen
 *   consumers from leaking internal scaffolding; vowen referencing itself
 *   in its own docs is the canonical case and must not trigger. Detection
 *   prefers explicit env override (CI sets VOWEN_VOWEN_REPO_NAME) then falls
 *   back to checking the cwd's basename and git remote.
 */

// Markdownlint-cli2 calls isInsideVowen() synchronously at rule init; an
// async spawn would require the rule loader to await, which markdownlint-cli2
// doesnt support.
// oxlint-disable-next-line vowen/prefer-async-spawn -- markdownlint-cli2 calls
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

// Repository identity stays fixed for one markdownlint invocation.
const vowenByCwd = new Map<string, boolean>()

export function isInsideVowen() {
  const envName = process.env['VOWEN_VOWEN_REPO_NAME']
  if (envName) {
    return envName === 'vowen'
  }
  const cwd = process.cwd()
  if (path.basename(cwd) === 'vowen') {
    return true
  }
  const cached = vowenByCwd.get(cwd)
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
    vowenByCwd.set(cwd, false)
    return false
  }
  const remote = r.stdout.toString().trim()
  const inside = /[/:]vowen(?:\.git)?$/.test(remote)
  vowenByCwd.set(cwd, inside)
  return inside
}
