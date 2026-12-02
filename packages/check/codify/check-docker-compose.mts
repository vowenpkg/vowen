#!/usr/bin/env node
/**
 * @file Enforce Docker Compose security hygiene when `docker-compose.{yml,yaml}`
 *   or `compose.{yml,yaml}` exist:
 *
 *   - Block `privileged: true`, `network_mode: host`, `pid: host`.
 *   - Block host root bind mounts (`- /:/...`).
 *   - Block `:latest` container images.
 *   - Block hardcoded secret env values (require `${VAR}`).
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'

export interface DockerComposeViolation {
  file: string
  line: number
  rule:
    | 'compose-privileged-mode'
    | 'compose-host-namespace'
    | 'compose-root-bind-mount'
    | 'compose-latest-image'
    | 'compose-hardcoded-secret'
  message: string
}

export interface DockerComposeSummary {
  ok: boolean
  checkedFiles: number
  violations: DockerComposeViolation[]
}

const PRIVILEGED_RE = /^privileged\s*:\s*true\b/iu
const HOST_NS_RE = /^(?:network_mode|pid)\s*:\s*['"]?host['"]?\b/iu
const ROOT_MOUNT_RE = /^-\s*['"]?\/:\/[^\s'"]*/u
const LATEST_IMAGE_RE = /^image\s*:\s*['"]?[^\s'"]+:latest['"]?\s*(?:#.*)?$/iu
const HARDCODED_SECRET_RE =
  /^(?:-\s*)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)[A-Z0-9_]*\s*[:=]\s*['"]?(?!\$\{?\w+\}?['"]?$)(?!['"]?$)[^\s'"]+/iu

export function checkDockerComposeText(
  relPath: string,
  text: string,
): DockerComposeViolation[] {
  const violations: DockerComposeViolation[] = []
  const lines = text.split('\n')

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    if (PRIVILEGED_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'compose-privileged-mode',
        message: 'Docker Compose `privileged: true` is forbidden.',
      })
    }
    if (HOST_NS_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'compose-host-namespace',
        message:
          'Docker Compose `network_mode: host` / `pid: host` is forbidden.',
      })
    }
    if (ROOT_MOUNT_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'compose-root-bind-mount',
        message: 'Mounting host root `/` into a container is forbidden.',
      })
    }
    if (LATEST_IMAGE_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'compose-latest-image',
        message:
          'Unpinned `:latest` Docker Compose image is forbidden; pin a version or digest.',
      })
    }
    if (HARDCODED_SECRET_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'compose-hardcoded-secret',
        message:
          'Hardcoded secret value in Docker Compose is forbidden; reference `${VAR}`.',
      })
    }
  }
  return violations
}

export function checkDockerCompose(
  rootDir = REPO_ROOT,
  relFiles: readonly string[] = [
    'docker-compose.yml',
    'docker-compose.yaml',
    'compose.yml',
    'compose.yaml',
  ],
): DockerComposeSummary {
  const violations: DockerComposeViolation[] = []
  let checkedFiles = 0
  for (const relPath of relFiles) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkDockerComposeText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckDockerComposeCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDockerCompose(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Docker Compose check passed (${summary.checkedFiles} file(s) verified).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const meta: ScriptMeta = {
  describe:
    'Validate docker-compose/compose YAML files disallow privileged mode, host namespaces, root mounts, :latest, and hardcoded secrets',
  help: 'Usage: node check-docker-compose.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckDockerComposeCli, meta)
}
