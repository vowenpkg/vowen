#!/usr/bin/env node
/**
 * @file Enforce Dockerfile security hygiene when present:
 *
 *   - Block `FROM ...:latest` or tagless base images.
 *   - Block `curl|wget ... | sh|bash` remote script pipes in `RUN`.
 *   - Block hardcoded secret values in `ENV`/`ARG` declarations.
 *   - Require a non-root `USER` instruction in final images.
 */

import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readRepoDirFiles, readTextCached } from './shared.mts'

export interface DockerHygieneViolation {
  file: string
  line: number
  rule:
    | 'docker-unpinned-base-image'
    | 'docker-curl-pipe-shell'
    | 'docker-hardcoded-secret'
    | 'docker-missing-nonroot-user'
    | 'docker-add-remote-url'
    | 'docker-chmod-777'
  message: string
}

export interface DockerHygieneSummary {
  ok: boolean
  checkedFiles: number
  violations: DockerHygieneViolation[]
}

const FROM_RE = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/iu
const CURL_PIPE_RE = /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/iu
const HARDCODED_SECRET_RE =
  /^(?:ENV|ARG)\s+[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)\s*=\s*(?!\$\{?\w+\}?$)\S+/iu
const USER_RE = /^USER\s+(\S+)/iu
const ADD_REMOTE_URL_RE = /^ADD\s+(?:--\S+\s+)*https?:\/\//iu
const DOCKER_CHMOD_777_RE = /\bchmod\b[^\n]*\b0?777\b/u

export function checkDockerfileText(
  relPath: string,
  text: string,
): DockerHygieneViolation[] {
  const violations: DockerHygieneViolation[] = []
  const lines = text.split('\n')
  let hasNonRootUser = false

  for (let index = 0, { length } = lines; index < length; index += 1) {
    const trimmed = lines[index]!.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const fromMatch = FROM_RE.exec(trimmed)
    if (fromMatch?.[1]) {
      const image = fromMatch[1]
      if (
        image !== 'scratch' &&
        (image.endsWith(':latest') ||
          (!image.includes(':') && !image.includes('@sha256:')))
      ) {
        violations.push({
          file: relPath,
          line: index + 1,
          rule: 'docker-unpinned-base-image',
          message: `Base image "${image}" is unpinned or uses :latest; pin a version tag or @sha256 digest.`,
        })
      }
    }
    if (CURL_PIPE_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'docker-curl-pipe-shell',
        message:
          'Piping curl/wget directly into a shell in Dockerfile is forbidden.',
      })
    }
    if (HARDCODED_SECRET_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'docker-hardcoded-secret',
        message: 'Hardcoded secret value in Dockerfile ENV/ARG is forbidden.',
      })
    }
    if (ADD_REMOTE_URL_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'docker-add-remote-url',
        message:
          'Using `ADD` with a remote URL skips checksum verification; download and verify explicitly instead.',
      })
    }
    if (DOCKER_CHMOD_777_RE.test(trimmed)) {
      violations.push({
        file: relPath,
        line: index + 1,
        rule: 'docker-chmod-777',
        message: 'World-writable `chmod 777` in Dockerfile is forbidden.',
      })
    }
    const userMatch = USER_RE.exec(trimmed)
    if (userMatch?.[1] && userMatch[1] !== 'root' && userMatch[1] !== '0') {
      hasNonRootUser = true
    }
  }

  if (!hasNonRootUser) {
    violations.push({
      file: relPath,
      line: 1,
      rule: 'docker-missing-nonroot-user',
      message: 'Dockerfile must declare a non-root `USER` instruction.',
    })
  }
  return violations
}

export function checkDockerHygiene(
  rootDir = REPO_ROOT,
  files?: readonly string[],
): DockerHygieneSummary {
  const candidates = files
    ? [...files]
    : (readRepoDirFiles(rootDir, '') ?? [])
        .filter(name => name === 'Dockerfile' || name.startsWith('Dockerfile.'))
        .toSorted()

  const violations: DockerHygieneViolation[] = []
  let checkedFiles = 0
  for (const relPath of candidates) {
    if (!hasRepoFile(rootDir, relPath)) {
      continue
    }
    checkedFiles += 1
    violations.push(
      ...checkDockerfileText(relPath, readTextCached(rootDir, relPath)),
    )
  }
  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  }
}

export function runCheckDockerHygieneCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkDockerHygiene(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `Docker hygiene check passed (${summary.checkedFiles} Dockerfile(s) verified).`,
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
    'Validate Dockerfiles pin base images, avoid curl|sh and hardcoded secrets, and set a non-root USER',
  help: 'Usage: node check-docker-hygiene.mts [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runCheckDockerHygieneCli, meta)
}
