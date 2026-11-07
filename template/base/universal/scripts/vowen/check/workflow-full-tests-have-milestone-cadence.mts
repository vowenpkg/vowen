#!/usr/bin/env node
/**
 * @file Full tests and coverage belong to milestone jobs. Ordinary pull
 *   requests and branch pushes use the keel runner's affected-test mode.
 *   This check parses workflow structure so comments and prose cannot satisfy
 *   it. A job may share a workflow with ordinary triggers when its `if`
 *   expression limits it to schedules, manual dispatches, or tags.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parse } from 'yaml'

import { getScriptLogger } from '../process/script-output.mts'
import {
  sharedGithubWorkflowsPath,
  sharedTemplateBaseGithubWorkflowsPath,
} from '../paths/util.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

interface CadenceFinding {
  job: string
  command: string
}

function hasOrdinaryTrigger(trigger: unknown): boolean {
  if (typeof trigger === 'string') {
    return trigger === 'pull_request' || trigger === 'push'
  }
  if (Array.isArray(trigger)) {
    return trigger.some(hasOrdinaryTrigger)
  }
  return (
    isPlainObject(trigger) && ('pull_request' in trigger || 'push' in trigger)
  )
}

function isMilestoneCondition(condition: unknown): boolean {
  if (typeof condition !== 'string' || condition.includes('!=')) {
    return false
  }
  const permitsMilestone =
    condition.includes("github.event_name == 'schedule'") ||
    condition.includes("github.event_name == 'workflow_dispatch'") ||
    condition.includes("startsWith(github.ref, 'refs/tags/')")
  const permitsOrdinary =
    condition.includes("github.event_name == 'pull_request'") ||
    condition.includes("github.event_name == 'push'")
  return permitsMilestone && !permitsOrdinary
}

function stepCommands(step: unknown): string[] {
  if (!isPlainObject(step)) {
    return []
  }
  const commands: string[] = []
  if (typeof step['run'] === 'string') {
    commands.push(step['run'])
  }
  if (isPlainObject(step['with'])) {
    for (const key of ['main-script', 'setup-script']) {
      if (typeof step['with'][key] === 'string') {
        commands.push(step['with'][key])
      }
    }
  }
  return commands
}

function isFullTestCommand(command: string): boolean {
  // Match root coverage without matching shard or aggregation commands.
  return (
    /\bpnpm\s+(?:run\s+)?test\s+--all\b/.test(command) ||
    /\bpnpm\s+(?:run\s+)?cover(?:\s|$)/m.test(command)
  )
}

export function findCadenceViolations(yamlText: string): CadenceFinding[] {
  const workflow: unknown = parse(yamlText)
  if (!isPlainObject(workflow) || !hasOrdinaryTrigger(workflow['on'])) {
    return []
  }
  const jobs = workflow['jobs']
  if (!isPlainObject(jobs)) {
    return []
  }
  const findings: CadenceFinding[] = []
  for (const [jobName, job] of Object.entries(jobs)) {
    if (!isPlainObject(job) || isMilestoneCondition(job['if'])) {
      continue
    }
    const steps = Array.isArray(job['steps']) ? job['steps'] : []
    for (const step of steps) {
      for (const command of stepCommands(step)) {
        if (isFullTestCommand(command)) {
          findings.push({ job: jobName, command: command.trim() })
        }
      }
    }
  }
  return findings
}

function workflowFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter(
      filename =>
        (filename.endsWith('.yml') || filename.endsWith('.yaml')) &&
        !filename.endsWith('.lock.yml'),
    )
    .toSorted()
    .map(filename => path.join(dir, filename))
}

export async function main(): Promise<void> {
  const errors: string[] = []
  for (const dir of [
    sharedGithubWorkflowsPath(REPO_ROOT),
    sharedTemplateBaseGithubWorkflowsPath(REPO_ROOT),
  ]) {
    for (const file of workflowFiles(dir)) {
      const relative = path.relative(REPO_ROOT, file)
      for (const finding of findCadenceViolations(readFileSync(file, 'utf8'))) {
        errors.push(
          `${relative} job ${JSON.stringify(finding.job)} runs ${JSON.stringify(finding.command)} during ordinary CI. ` +
            'Use pnpm test --ci for pull requests and branch pushes. Move full coverage to a weekly, manual, or release job.',
        )
      }
    }
  }
  if (errors.length > 0) {
    logger.error(
      `workflow-full-tests-have-milestone-cadence: ${errors.length} finding(s):`,
    )
    for (let i = 0, { length } = errors; i < length; i += 1) {
      const error = errors[i]!
      logger.error(`  ${error}`)
    }
    process.exitCode = 1
    return
  }
  debugNs('keel:check', 'workflow full tests use milestone cadence.')
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks full tests and coverage do not run during ordinary pull requests and branch pushes',
  help: 'Usage: node scripts/vowen/check/workflow-full-tests-have-milestone-cadence.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
