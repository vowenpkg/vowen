#!/usr/bin/env node
/*
 * Audit workflow action references and the approved advanced CodeQL contract.
 * External actions require the exact approved CodeQL or Depot revision.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { gitSync } from '../git/exec.mts'
import { extractUses } from './gha-allowlist-matches-template-uses.mts'
import { checkWorkflowActionsLockCoverage } from './workflow-actions-are-locked.mts'
import {
  isSelfActionReference,
  parseActionReference,
} from '../workflow/actions-lock/refs.mts'
import {
  CODEQL_WORKFLOW_PATH,
  codeqlWorkflowProblems,
  isApprovedCodeqlAction,
} from '../security/codeql-workflow.mts'
import { scanPresentLanguages } from '../security/posture-probe.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const APPROVED_DEPOT_SETUP =
  'depot/setup-action@91bc8495a33ebfc504ffc89e5674379ccf23c29c'

/**
 * Tracked `.github/workflows/*.yml` files. These are the workflows that
 * actually run. Uses `git ls-files` so untracked draft workflows are not
 * scanned.
 */
export function trackedWorkflowFiles(cwd: string): string[] {
  const result = gitSync(['ls-files', '-z', '.github/workflows'], {
    cwd,
  })
  if (result.status !== 0) {
    return []
  }
  return String(result.stdout ?? '')
    .split('\0')
    .filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))
}

/**
 * The `uses:` refs in a workflow file's text. Pure over the file content.
 */
export function extractUsesRefs(content: string): string[] {
  return extractUses(content)
}

/**
 * Local composites, container images and explicitly approved action pins.
 */
export function isAllowedRef(
  ref: string,
  options?: { lockCovered?: boolean | undefined } | undefined,
): boolean {
  const config = { __proto__: null, ...options }
  const parsed = parseActionReference(ref)
  return (
    ref.startsWith('./') ||
    isSelfActionReference(ref) ||
    ref.startsWith('docker://') ||
    ref === APPROVED_DEPOT_SETUP ||
    isApprovedCodeqlAction(ref) ||
    isLockedExternalReference(parsed, {
      lockCovered: config.lockCovered === true,
    })
  )
}

function isLockedExternalReference(
  parsed: ReturnType<typeof parseActionReference>,
  options?: { readonly lockCovered?: boolean | undefined } | undefined,
): boolean {
  const config = { __proto__: null, ...options }
  return (
    config.lockCovered === true &&
    (parsed.kind === 'external-action' ||
      parsed.kind === 'reusable-workflow') &&
    !(
      parsed.owner?.toLowerCase() === 'depot' &&
      parsed.repository?.toLowerCase() === 'setup-action'
    ) &&
    !(
      parsed.owner?.toLowerCase() === 'github' &&
      parsed.repository?.toLowerCase() === 'codeql-action'
    )
  )
}

/**
 * Violations in one workflow file: the `uses:` refs that are not local and not
 * a container image. Pure over the injected content.
 */
export function scanWorkflow(
  content: string,
  file: string,
  options?:
    | {
        languages?: readonly string[] | undefined
        lockCovered?: boolean | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options }
  const { languages, lockCovered } = opts
  const refs = extractUsesRefs(content)
  const violations: string[] = []
  for (const ref of refs) {
    if (!isAllowedRef(ref, { lockCovered })) {
      violations.push(
        `${file}: uses: ${ref} - unapproved third-party action; use a vowen inline composite or an approved exact action pin.`,
      )
    }
  }
  if (file === CODEQL_WORKFLOW_PATH) {
    violations.push(
      ...(languages
        ? codeqlWorkflowProblems(content, languages)
        : [
            'CodeQL language inventory is unavailable; inspect the tracked source before validating the workflow',
          ]
      ).map(problem => `${file}: ${problem}`),
    )
  }
  return violations
}

export function main(): void {
  const cwd = '.'
  const files = trackedWorkflowFiles(cwd)
  const lockCoverage = checkWorkflowActionsLockCoverage({ repositoryRoot: cwd })
  const violations: string[] = [...lockCoverage.findings]
  for (const file of files) {
    let content: string
    try {
      content = readFileSync(path.join(cwd, file), 'utf8')
    } catch {
      continue
    }
    violations.push(
      ...scanWorkflow(content, file, {
        languages:
          file === CODEQL_WORKFLOW_PATH ? scanPresentLanguages(cwd) : undefined,
        lockCovered: lockCoverage.coveredWorkflows.has(file),
      }),
    )
  }
  if (violations.length > 0) {
    for (let i = 0, { length } = violations; i < length; i += 1) {
      logger.fail(violations[i]!)
    }
    logger.error('')
    logger.error(
      `${violations.length} workflow action violation(s) found. Use vowen composites or approved exact pins and repair the CodeQL contract.`,
    )
    process.exitCode = 1
    return
  }
  logger.log(
    'workflow actions use local composites, container images or approved exact pins.',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks workflow action references against local composites, container images and approved exact action pins',
  help: `Usage: node .vowen/scripts/check/third-party-actions-are-absent.mts

Scans .github/workflows/*.yml for \`uses:\` refs that are not local composites
(./...) or container images (docker://). A third-party \`uses: <owner>/<repo>@<sha>\`
requires an approved exact CodeQL or Depot pin. The CodeQL workflow must preserve
language planning, cancellation and complete analysis. Auto-discovered by \`check --all\`.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
