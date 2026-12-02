#!/usr/bin/env node
/**
 * @file Enforce `.devcontainer/devcontainer.json` security when present:
 *
 *   - Valid JSON object.
 *   - Block `--privileged` in `runArgs`.
 *   - Block unpinned `:latest` container `image`.
 *   - Block hardcoded secrets in `containerEnv` / `remoteEnv` (require
 *     `${localEnv:...}` or `${containerEnv:...}`).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface DevcontainerViolation {
  rule:
    | 'devcontainer-invalid-json'
    | 'devcontainer-privileged'
    | 'devcontainer-latest-image'
    | 'devcontainer-hardcoded-secret'
  message: string
}

export interface DevcontainerSummary {
  ok: boolean
  present: boolean
  violations: DevcontainerViolation[]
}

const SECRET_KEY_RE = /(?:TOKEN|SECRET|API_KEY|PASSWORD|AUTH)/iu
const ENV_REF_RE = /^\$\{(?:localEnv|containerEnv):[A-Za-z0-9_:-]+\}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function checkDevcontainerText(
  rawText: string,
): DevcontainerViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return [
      {
        rule: 'devcontainer-invalid-json',
        message: `Invalid JSON: ${String(error)}`,
      },
    ]
  }
  if (!isRecord(parsed)) {
    return [
      {
        rule: 'devcontainer-invalid-json',
        message: '.devcontainer/devcontainer.json root must be a JSON object.',
      },
    ]
  }
  const violations: DevcontainerViolation[] = []
  const image =
    typeof parsed['image'] === 'string' ? parsed['image'].trim() : ''
  if (image.endsWith(':latest')) {
    violations.push({
      rule: 'devcontainer-latest-image',
      message: `Devcontainer image "${image}" uses :latest; pin a version tag or @sha256 digest.`,
    })
  }
  const runArgs = Array.isArray(parsed['runArgs']) ? parsed['runArgs'] : []
  if (
    runArgs.some(
      arg => typeof arg === 'string' && arg.trim() === '--privileged',
    )
  ) {
    violations.push({
      rule: 'devcontainer-privileged',
      message: 'Devcontainer runArgs must not include `--privileged`.',
    })
  }
  for (const field of ['containerEnv', 'remoteEnv'] as const) {
    const env = parsed[field]
    if (!isRecord(env)) {
      continue
    }
    for (const [key, rawVal] of Object.entries(env)) {
      const val = typeof rawVal === 'string' ? rawVal.trim() : ''
      if (SECRET_KEY_RE.test(key) && val && !ENV_REF_RE.test(val)) {
        violations.push({
          rule: 'devcontainer-hardcoded-secret',
          message: `Hardcoded secret "${field}.${key}" in devcontainer.json; use \`\${localEnv:${key}}\`.`,
        })
      }
    }
  }
  return violations
}

export function checkDevcontainer(rootDir = REPO_ROOT): DevcontainerSummary {
  if (!hasRepoFile(rootDir, '.devcontainer/devcontainer.json')) {
    return { ok: true, present: false, violations: [] }
  }
  const violations = checkDevcontainerText(
    readTextCached(rootDir, '.devcontainer/devcontainer.json'),
  )
  return {
    ok: violations.length === 0,
    present: true,
    violations,
  }
}

export function runCheckDevcontainerCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDevcontainer(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      summary.present
        ? 'Devcontainer config check passed.'
        : 'Devcontainer config check passed (no .devcontainer/devcontainer.json present).',
    )
  } else {
    for (const v of summary.violations) {
      console.error(
        `FAIL [${v.rule}] .devcontainer/devcontainer.json: ${v.message}`,
      )
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate .devcontainer/devcontainer.json disallows --privileged, :latest images, and hardcoded secrets',
  help: 'Usage: node check-devcontainer.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckDevcontainerCli, meta)
}
