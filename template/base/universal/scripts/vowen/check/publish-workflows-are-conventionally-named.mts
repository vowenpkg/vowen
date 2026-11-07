#!/usr/bin/env node
/*
 * @file Keel-wide check: a GitHub Actions workflow that does recognizable
 *   registry-publish work must carry the `publish-<target>[-<variant>].yml`
 *   filename, bind the matching publish environment on its
 *   publish job, and mint an OIDC token (`id-token: write`). The keel
 *   publishes through a fixed workflow-file vocabulary that npm's / crates.io's
 *   trusted-publisher config PINS BY FILENAME:
 *
 *     publish-npm.yml     → an npm registry publish   (environment: publish-npm)
 *     publish-cargo.yml   → a `cargo publish`         (environment: publish-cargo)
 *     publish-go.yml      → a Go module tag-push publish (environment: go-publish)
 *
 *   A `-<variant>` suffix is allowed for a second same-target publisher in one
 *   repo (`publish-npm-cli-exe.yml` stages a bespoke second npm artifact); the
 *   environment + OIDC rules still apply.
 *
 *   The check is BODY-DRIVEN, not name-guessing: it classifies each workflow's
 *   body to the registry it actually publishes to (`npm publish` / `pnpm
 *   publish` / `npm-publish.mts` / `npm/publish/run.mts` / `cargo publish` /
 *   `cargo-publish.mts` / `go-publish.mts`), then fails when:
 *
 *     - FILENAME     — a publishing body lives under a non-conventional name
 *                      (`provenance.yml`, `npm-publish.yml`, a bare
 *                      `publish.yml`) instead of `publish-<target>[-variant].yml`.
 *                      This is the drift that hid keel-cli's live npm
 *                      publisher under `provenance.yml`.
 *     - ENVIRONMENT  — the publish job does not bind the `<target>-publish`
 *                      GitHub environment (the human-approval + trusted-
 *                      publisher gate; the OIDC exchange is scoped to it).
 *     - OIDC         — the workflow never grants `id-token: write`, so npm /
 *                      crates.io trusted publishing can't mint its short-lived
 *                      token and a long-lived registry secret is implied.
 *
 *   A workflow whose body does NO recognizable registry-publish work is ignored
 *   here (a `release-github.yml`, a CI workflow). Reusable `workflow_call`
 *   publishers that delegate the environment via an input surface as an
 *   ENVIRONMENT finding under their, already non-conventional, filename — which
 *   is the intended signal to retire them.
 *
 *   INFORMATIONAL for now (exit 0, lists findings): the keel is mid-migration
 *   off the legacy `provenance.yml` / `publish-npm.yml` shapes. Pure
 *   classification (`classifyPublishWorkflow`) is exported for unit tests; the
 *   scan/report is the thin CLI shell. Flip MODE to 'strict' (exit 1) once the
 *   keel backlog clears — the twin `release-publish-scripts-are-conventionally-
 *   named.mts` (package.json script names) is already enforcing.
 *
 *   Usage: node scripts/vowen/check/publish-workflows-are-conventionally-named.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { CANONICAL_ENVIRONMENT_NAME } from '../registry/npm/settings/trusted-publisher/plan.mts'
import { extractRunLines } from './publish-workflows-are-staged-fail-closed.mts'

const logger = getScriptLogger()

// Report-only until the keel clears the legacy provenance.yml / publish-npm.yml
// backlog; flip to 'strict' (exit 1) after. Mirrors the report→strict rollout
// of the other publish-surface gates, published-packages-have-files-field, etc.
const MODE: 'report' | 'strict' = 'report'

export type PublishTarget = 'npm' | 'cargo' | 'go'

// Body → target patterns. Each entry maps a registry target to the regexes that
// identify that target's publish work in a workflow BODY. Ordered so
// classification is deterministic; a body matching more than one target is an
// ambiguous combined orchestration and is skipped, not this check's concern.
const TARGET_SIGNATURES: ReadonlyArray<{
  readonly target: PublishTarget
  readonly patterns: readonly RegExp[]
}> = [
  {
    target: 'npm',
    // require-regex-comment: a body running a DIRECT `npm publish` step —
    // `npm/pnpm/yarn publish`, `pnpm stage publish`, or the canonical
    // npm/publish/run-cli.mts runner. Deliberately NOT npm/publish/run.mts: that
    // is the dispatch/reconcile engine invoked by the canonical publish:npm
    // package script, not a primary publisher, so matching it would false-flag
    // release-reconcile.yml as drift.
    patterns: [
      /\b(?:npm|pnpm|yarn)\s+publish\b/,
      /\bpnpm\s+stage\s+publish\b/,
      /\bscripts\/vowen\/npm\/publish\/run-cli\.mts\b/,
    ],
  },
  {
    target: 'cargo',
    // require-regex-comment: a body running `cargo publish` or invoking the
    // canonical registry/cargo/publish/run.mts engine.
    patterns: [
      /\bcargo\s+publish\b/,
      /\bscripts\/vowen\/registry\/cargo\/publish\/run\.mts\b/,
    ],
  },
  {
    target: 'go',
    // require-regex-comment: a body invoking the canonical go-publish.mts engine
    // (Go has no `go publish` command — a module publishes by pushing a tag).
    patterns: [/\bgo-publish\.mts\b/],
  },
]

export interface PublishWorkflowVerdict {
  readonly target: PublishTarget
  readonly expectedEnvironment: string
  readonly filenameOk: boolean
  readonly environmentOk: boolean
  readonly oidcOk: boolean
  readonly ok: boolean
  readonly issues: readonly string[]
}

/**
 * The environment name a workflow binds, if any. Reads the FIRST `environment:`
 * key (job-level) as either a bare string or the object form (`environment:\n
 * name: <x>`), and tolerates the conditional expression form
 * (`environment: ${{ ... 'publish:npm' ... }}`) by scanning the value for a
 * `<target>-publish` token. Returns undefined when no environment is bound.
 * Pure — a deliberately thin regex read, not a YAML parse (mirrors the
 * body-driven style of the sibling checks).
 */
export function extractsEnvironment(
  body: string,
  expectedEnvironment: string,
): boolean {
  // Bare or expression form on the same line: `environment: <value>`.
  const inline = body.match(/^\s*environment:\s*(.+)$/m)
  if (inline?.[1]?.includes(expectedEnvironment)) {
    return true
  }
  // Object form: `environment:` then a `name:` child.
  const objForm = body.match(/^\s*environment:\s*\n\s*name:\s*(.+)$/m)
  if (objForm?.[1]?.includes(expectedEnvironment)) {
    return true
  }
  return false
}

/**
 * Classify one workflow (filename + body) against the publish-workflow
 * convention. Returns the verdict when the body performs recognizable
 * registry-publish work for exactly one target, or null when the body does no
 * such work, or is ambiguously multi-target. Pure so it is unit-tested without
 * a filesystem.
 */
export function classifyPublishWorkflow(
  fileName: string,
  body: string,
): PublishWorkflowVerdict | null {
  const trimmed = body.trim()
  if (!trimmed) {
    // External API contract: the unit test suite asserts strict equality
    // against this exact `null` return value.
    // oxlint-disable-next-line keel/prefer-undefined-over-null -- external
    return null
  }
  const matched = TARGET_SIGNATURES.filter(sig =>
    sig.patterns.some(re => re.test(trimmed)),
  )
  // No target, or an ambiguous combined body → not this check's concern.
  if (matched.length !== 1) {
    // External API contract: the unit test suite asserts strict equality
    // against this exact `null` return value.
    // oxlint-disable-next-line keel/prefer-undefined-over-null -- external
    return null
  }
  const { target } = matched[0]!
  // A workflow whose EVERY publish invocation carries `--dry-run` validates
  // the release path without ever uploading — it is not a publisher, and
  // requiring it to bind the publish environment / mint an OIDC token would
  // hand a token to a job that must never have one. Least privilege wins over
  // pattern-matching the command name. Scanned over `run:` content only: the
  // workflow's own `name:` can say "`npm publish`" without running one.
  const invocationLines = extractRunLines(trimmed)
    .map(runLine => runLine.text)
    .filter(text =>
      TARGET_SIGNATURES.some(sig => sig.patterns.some(re => re.test(text))),
    )
  if (
    invocationLines.length > 0 &&
    invocationLines.every(line => /--dry-run\b/.test(line))
  ) {
    // External API contract: the unit test suite asserts strict equality
    // against this exact `null` return value.
    // oxlint-disable-next-line keel/prefer-undefined-over-null -- external
    return null
  }
  const expectedEnvironment =
    target === 'npm' ? CANONICAL_ENVIRONMENT_NAME : `${target}-publish`
  const base = path.basename(fileName)
  // `publish-<target>.yml` or `publish-<target>-<variant>.yml`.
  const nameRe = new RegExp(
    `^publish-${target}(?:-[a-z0-9-]+)?\\.(?:yml|yaml)$`,
  )
  const filenameOk = nameRe.test(base)
  const environmentOk = extractsEnvironment(trimmed, expectedEnvironment)
  const oidcOk = /\bid-token:\s*write\b/.test(trimmed)
  const issues: string[] = []
  if (!filenameOk) {
    issues.push(
      `filename "${base}" should match ${expectedEnvironment}[-<variant>].yml`,
    )
  }
  if (!environmentOk) {
    issues.push(`publish job should bind environment: ${expectedEnvironment}`)
  }
  if (!oidcOk) {
    issues.push(
      'workflow should grant id-token: write (OIDC trusted publishing)',
    )
  }
  return {
    target,
    expectedEnvironment,
    filenameOk,
    environmentOk,
    oidcOk,
    ok: filenameOk && environmentOk && oidcOk,
    issues,
  }
}

export interface PublishWorkflowFinding {
  readonly file: string
  readonly target: PublishTarget
  readonly issues: readonly string[]
}

export async function scanRepo(
  repoRoot: string,
): Promise<PublishWorkflowFinding[]> {
  const workflows = await collectTrackedFiles(
    ['.github/workflows/*.yml', '.github/workflows/*.yaml'],
    { cwd: repoRoot, expectMatches: true },
  )
  const findings: PublishWorkflowFinding[] = []
  for (const rel of workflows) {
    const abs = path.join(repoRoot, rel)
    if (!existsSync(abs)) {
      continue
    }
    let body: string
    try {
      body = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const verdict = classifyPublishWorkflow(rel, body)
    if (verdict && !verdict.ok) {
      findings.push({
        file: rel,
        target: verdict.target,
        issues: verdict.issues,
      })
    }
  }
  return findings
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const findings = await scanRepo(REPO_ROOT)
  if (!findings.length) {
    if (!quiet) {
      debugNs(
        'keel:check',
        '[publish-workflows-are-conventionally-named] publish workflows follow ' +
          'the publish-<target>[-variant].yml + environment + OIDC convention.',
      )
    }
    return 0
  }
  const strict = MODE === 'strict'
  const report = strict ? logger.fail : logger.warn
  report.call(
    logger,
    `[publish-workflows-are-conventionally-named] ${findings.length} ` +
      `publish workflow(s) drift from the publish-<target> convention` +
      (strict ? ':' : ' (report-only):'),
  )
  logger.group()
  for (const f of findings) {
    report.call(logger, `${f.file}  [${f.target}]`)
    logger.group()
    for (const issue of f.issues) {
      report.call(logger, issue)
    }
    logger.groupEnd()
  }
  logger.groupEnd()
  logger.log(
    'Fix: rename the workflow to publish-<target>[-variant].yml, bind the ' +
      '<target>-publish environment on the publish job, and grant id-token: ' +
      'write. Trusted-publisher config pins the filename — reconfigure the ' +
      'registry entry in lock-step with any rename.',
  )
  if (strict) {
    process.exitCode = 1
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that registry-publish workflows carry the conventional names',
  help: `Usage: node scripts/vowen/check/publish-workflows-are-conventionally-named.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
