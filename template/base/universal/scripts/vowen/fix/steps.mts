import { existsSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { applyClaudeMdTrim } from '../lib/claude-md-trim.mts'
import { applyStableAliasReconcile } from '../lib/stable-alias.mts'
import {
  sharedConfigKeelPnpmWorkspaceKeelYamlPath,
  sharedTemplateBaseAgentsMdPath,
  sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath,
  sharedTemplateBasePnpmWorkspaceYamlPath,
} from '../paths/util.mts'
import { orderFixSteps } from './plan.mts'
import type { FixContext, FixStep } from './plan.mts'

function scopedArgs(context: FixContext): string[] {
  return context.all ? ['--all'] : [...context.files]
}

function scriptStep(
  id: string,
  phase: FixStep['phase'],
  script: string,
  args: readonly string[] = [],
  verifies?: readonly string[] | undefined,
): FixStep {
  return {
    id,
    phase,
    command: { command: 'node', args: [`scripts/vowen/${script}`, ...args] },
    verifies,
  }
}

function addFormatSteps(steps: FixStep[], args: readonly string[]): void {
  steps.push(scriptStep('format:repair', 'repair', 'format.mts', args))
  steps.push(
    scriptStep(
      'format:verify',
      'verify',
      'format.mts',
      ['--check', ...args],
      ['format:repair'],
    ),
  )
}

function addUmbrellaRepairs(steps: FixStep[], context: FixContext): void {
  if (existsSync(path.join(context.root, '.github'))) {
    steps.push({
      id: 'actions:repair',
      phase: 'repair',
      command: { command: 'zizmor', args: ['--fix', '.github/'] },
    })
  }
  if (
    existsSync(path.join(context.root, '.claude')) &&
    existsSync(path.join(context.root, 'node_modules/.bin/agentshield'))
  ) {
    steps.push({
      id: 'agents:repair',
      phase: 'repair',
      command: {
        command: 'pnpm',
        args: ['exec', 'agentshield', 'scan', '--fix'],
      },
    })
  }
  steps.push(
    scriptStep('deps:repair', 'repair', 'doctor.mts', ['--fix', '--from-fix']),
  )
}

function addPrimaryVerify(
  steps: FixStep[],
  context: FixContext,
  args: readonly string[],
  repairIds: readonly string[],
  config: { readonly fullCheck: boolean; readonly js: boolean },
): void {
  if (config.fullCheck || context.domain === 'build') {
    steps.push(
      scriptStep('check:verify', 'verify', 'check.mts', args, repairIds),
    )
  } else if (context.domain === 'types') {
    steps.push(scriptStep('types:verify', 'verify', 'type.mts', [], repairIds))
  } else if (config.js && context.domain !== 'format') {
    steps.push(scriptStep('lint:verify', 'verify', 'lint.mts', args, repairIds))
  }
}

function addRepairSteps(
  steps: FixStep[],
  context: FixContext,
  args: readonly string[],
  repairIds: string[],
  config: { readonly js: boolean; readonly umbrella: boolean },
): void {
  if (config.js && context.domain !== 'format') {
    const lint = scriptStep('lint:repair', 'repair', 'lint.mts', [
      '--fix',
      ...args,
    ])
    steps.push(lint)
    repairIds.push(lint.id)
  }
  if (context.domain === 'format') {
    addFormatSteps(steps, args)
  }
  if (config.umbrella && !context.jsOnly && (context.all || context.repoOnly)) {
    addUmbrellaRepairs(steps, context)
  }
  if (context.domain === 'fix' && context.all) {
    steps.push(scriptStep('sweep:repair', 'repair', 'sweep.mts'))
  }
  if (config.umbrella) {
    steps.push({ id: 'metadata:repair', phase: 'repair', run: metadataRepairs })
  }
  if (config.umbrella && config.js && !context.noAi && context.all) {
    steps.push(scriptStep('lint:assist', 'repair', 'ai-lint-fix.mts', args))
    repairIds.push('lint:assist')
  }
}

function addBuildStep(
  steps: FixStep[],
  context: FixContext,
  config: { readonly fullCheck: boolean },
): void {
  if (
    (context.domain === 'build' || config.fullCheck) &&
    existsSync(path.join(context.root, 'package.json'))
  ) {
    steps.push({
      id: 'build:prepare',
      phase: 'build',
      command: { command: 'pnpm', args: ['run', 'build'] },
    })
  }
}

function addTestOrCoverVerify(
  steps: FixStep[],
  context: FixContext,
  args: readonly string[],
): void {
  const { domain } = context
  if (domain !== 'cover' && domain !== 'test') {
    return
  }
  const verifyArgs = context.lane ? [...args, '--lane', context.lane] : args
  steps.push(
    scriptStep(`${domain}:verify`, 'verify', `${domain}.mts`, verifyArgs),
  )
}

export function metadataRepairFiles(root: string): string[] {
  return [
    path.join(root, 'pnpm-workspace.yaml'),
    sharedConfigKeelPnpmWorkspaceKeelYamlPath(root),
    sharedTemplateBasePnpmWorkspaceYamlPath(root),
    sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(root),
    path.join(root, 'AGENTS.md'),
    sharedTemplateBaseAgentsMdPath(root),
  ]
}

function metadataRepairs(context: FixContext): number {
  const targets = metadataRepairFiles(context.root)
  applyStableAliasReconcile(
    targets
      .slice(0, 4)
      .filter(
        file =>
          context.all ||
          context.repoOnly ||
          context.files.includes(
            normalizePath(path.relative(context.root, file)),
          ),
      ),
  )
  applyClaudeMdTrim(
    targets
      .slice(4)
      .filter(
        file =>
          context.all ||
          context.repoOnly ||
          context.files.includes(
            normalizePath(path.relative(context.root, file)),
          ),
      ),
  )
  return 0
}

export function buildFixSteps(context: FixContext): FixStep[] {
  const steps: FixStep[] = []
  const args = scopedArgs(context)
  const { domain } = context
  const umbrella = domain === 'check' || domain === 'fix'
  const js = !context.repoOnly && domain !== 'build'
  const fullCheck =
    domain === 'check' ||
    (domain === 'fix' && (context.all || context.repoOnly) && !context.jsOnly)
  const repairIds: string[] = []
  addRepairSteps(steps, context, args, repairIds, { js, umbrella })
  addBuildStep(steps, context, { fullCheck })
  addPrimaryVerify(steps, context, args, repairIds, { fullCheck, js })
  addTestOrCoverVerify(steps, context, args)
  return orderFixSteps(steps)
}
