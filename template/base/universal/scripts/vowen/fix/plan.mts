import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { resolveExplicitFiles, resolveScopeMode } from '../lint/scope-flags.mts'
import type { ScopeMode } from '../lint/scope-flags.mts'
import type { TestLane } from '../constants/test-budget.mts'

export type FixDomain =
  | 'fix'
  | 'check'
  | 'lint'
  | 'types'
  | 'test'
  | 'cover'
  | 'format'
  | 'build'
export type FixPhase =
  | 'repair'
  | 'generate'
  | 'synchronize'
  | 'build'
  | 'verify'

export interface FixContext {
  readonly all: boolean
  readonly args: readonly string[]
  readonly domain: FixDomain
  readonly dryRun: boolean
  readonly files: readonly string[]
  readonly jsOnly: boolean
  readonly lane?: TestLane | undefined
  readonly noAi: boolean
  readonly ownedFileHashes?: Readonly<Record<string, string>> | undefined
  readonly ownedFiles?: readonly string[] | undefined
  readonly repoOnly: boolean
  readonly root: string
  readonly scope: ScopeMode
}

export interface FixCommand {
  readonly command: string
  readonly args: readonly string[]
}

export interface FixStep {
  readonly dependsOn?: readonly string[] | undefined
  readonly id: string
  readonly missingHandler?: FixMissingHandler | undefined
  readonly outputs?: readonly string[] | undefined
  readonly phase: FixPhase
  readonly command?: FixCommand | undefined
  readonly prepareWrites?:
    | ((context: FixContext) => readonly string[] | Promise<readonly string[]>)
    | undefined
  readonly run?: ((context: FixContext) => number | Promise<number>) | undefined
  readonly writes?: readonly string[] | undefined
  readonly verifies?: readonly string[] | undefined
}

export interface FixStepResult {
  readonly blockedBy?: string | undefined
  readonly id: string
  readonly phase: FixPhase
  readonly exitCode: number
  readonly skipped?: boolean | undefined
}

export interface FixMissingHandler {
  readonly checkId: string
  readonly locations: readonly string[]
  readonly reason: string
  readonly suggestedHandler: string
}

export interface FixReceipt {
  readonly domain: FixDomain
  readonly scope: ScopeMode
  readonly files: readonly string[]
  readonly dryRun: boolean
  readonly exitCode: number
  readonly generatedArtifacts?: readonly string[] | undefined
  readonly missingHandlers?: readonly FixMissingHandler[] | undefined
  readonly steps: readonly FixStepResult[]
  readonly planned: readonly string[]
  readonly repoExtension?: string | undefined
}

export function shouldSkipCleanScope(
  argv: readonly string[],
  files: readonly string[],
): boolean {
  return (
    !argv.includes('--all') &&
    !argv.includes('--repo') &&
    resolveExplicitFiles(argv).length === 0 &&
    files.length === 0
  )
}

interface ParsedFixArguments {
  args: string[]
  lane: TestLane | undefined
  selectors: Set<string>
}

function isFixLane(value: string | undefined): value is TestLane {
  return value === 'fast' || value === 'mid' || value === 'slow'
}

function selectFixLane(
  value: string | undefined,
  state: ParsedFixArguments,
): void {
  if (state.lane || !isFixLane(value)) {
    throw new Error(
      'Invalid repair lane. Where: --lane. Saw an unknown or repeated lane; wanted fast, mid, or slow. Fix: select one lane.',
    )
  }
  state.lane = value
}

function collectFixArgument(arg: string, state: ParsedFixArguments): void {
  if (['--all', '--changed', '--modified', '--staged'].includes(arg)) {
    state.selectors.add(arg === '--changed' ? '--modified' : arg)
  }
  if (arg.startsWith('--range=')) {
    if (arg === '--range=') {
      throw new Error(
        'Invalid repair range. Where: --range. Saw an empty range; wanted a Git revision range. Fix: select the commits to repair.',
      )
    }
    state.selectors.add('--range')
  } else if (
    arg.startsWith('-') &&
    ![
      '--all',
      '--changed',
      '--js',
      '--modified',
      '--no-ai',
      '--quiet',
      '--repo',
      '--silent',
      '--staged',
    ].includes(arg)
  ) {
    throw new Error(
      `Unknown repair option. Where: arguments. Saw ${arg}; wanted a supported scope or repair option. Fix: run pnpm run fix --help.`,
    )
  }
  if (!['--js', '--no-ai', '--repo'].includes(arg)) {
    state.args.push(arg)
  }
}

function collectFixArguments(
  domain: FixDomain,
  argv: readonly string[],
): ParsedFixArguments {
  const state: ParsedFixArguments = {
    args: [],
    lane: undefined,
    selectors: new Set(),
  }
  for (let index = 0, { length } = argv; index < length; index += 1) {
    const arg = argv[index]!
    if (arg === '--lane') {
      index += 1
      selectFixLane(argv[index], state)
    } else if (arg.startsWith('--lane=')) {
      selectFixLane(arg.slice('--lane='.length), state)
    } else if ((domain === 'cover' || domain === 'test') && isFixLane(arg)) {
      selectFixLane(arg, state)
    } else {
      collectFixArgument(arg, state)
    }
  }
  return state
}

function normalizeFixFile(file: string, root: string): string {
  const rel = normalizePath(path.relative(root, path.resolve(root, file)))
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
    throw new Error(
      `Repair scope escapes the repository. Where: ${file}. Saw an external path; wanted a repository path. Fix: select a file inside the repository.`,
    )
  }
  return rel
}

export function parseFixContext(
  domain: FixDomain,
  argv: readonly string[],
  root: string,
  options: { readonly discovered?: readonly string[] | undefined } = {},
): FixContext {
  const { args, lane, selectors } = collectFixArguments(domain, argv)
  if (
    selectors.size > 1 ||
    (argv.includes('--js') && argv.includes('--repo'))
  ) {
    throw new Error(
      'Conflicting repair selectors. Where: arguments. Saw multiple scopes or modes; wanted one scope and mode. Fix: choose one selector.',
    )
  }
  if (lane && domain !== 'cover' && domain !== 'test') {
    throw new Error(
      'Invalid repair lane. Where: command. Saw a lane outside test or cover; wanted a test or cover repair. Fix: remove --lane.',
    )
  }
  const explicit = resolveExplicitFiles(args)
  const discovered = options.discovered ?? []
  const files = [...new Set(explicit.length ? explicit : discovered)].map(
    file => normalizeFixFile(file, root),
  )
  return {
    all: args.includes('--all') && explicit.length === 0,
    args,
    domain,
    dryRun: false,
    files,
    jsOnly: argv.includes('--js'),
    lane,
    noAi: argv.includes('--no-ai'),
    ownedFileHashes: {},
    ownedFiles: [],
    repoOnly: argv.includes('--repo'),
    root,
    scope: resolveScopeMode(args),
  }
}

export function orderFixSteps(steps: readonly FixStep[]): FixStep[] {
  const ids = new Map<string, FixStep>()
  for (const step of steps) {
    const prior = ids.get(step.id)
    if (prior && prior !== step) {
      throw new Error(
        `Duplicate repair phase. Where: ${step.id}. Saw two registrations; wanted one phase. Fix: reuse the registered phase.`,
      )
    }
    ids.set(step.id, step)
  }
  const result = [...ids.values()]
  validateFixSteps(result, ids)
  const phaseOrder = ['repair', 'generate', 'synchronize', 'build', 'verify']
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: FixStep[] = []
  const visit = (step: FixStep): void => {
    visitFixStep(step, ids, ordered, visited, visiting, visit)
  }
  for (let i = 0, { length } = phaseOrder; i < length; i += 1) {
    const phase = phaseOrder[i]!
    for (let j = 0, { length: stepsLength } = result; j < stepsLength; j += 1) {
      const step = result[j]!
      if (step.phase === phase) {
        visit(step)
      }
    }
  }
  return ordered
}

function validateFixSteps(
  steps: readonly FixStep[],
  ids: ReadonlyMap<string, FixStep>,
): void {
  for (let i = 0, { length } = steps; i < length; i += 1) {
    validateFixStep(steps[i]!, ids)
  }
}

function validateFixStep(
  step: FixStep,
  ids: ReadonlyMap<string, FixStep>,
): void {
  const validPhase = ['repair', 'generate', 'synchronize', 'build', 'verify']
  const invalidExecution = Boolean(step.command) === Boolean(step.run)
  if (!step.id || !validPhase.includes(step.phase)) {
    throw new Error(
      'Invalid repair phase. Where: phase registry. Saw invalid phase metadata; wanted a registered phase. Fix: correct the registration.',
    )
  }
  if (
    (invalidExecution && !step.missingHandler) ||
    (step.missingHandler && !invalidExecution)
  ) {
    throw new Error(
      'Invalid repair phase. Where: phase registry. Saw invalid execution metadata; wanted one command or callback. Fix: correct the registration.',
    )
  }
  validateFixTargets(step, ids)
}

function validateFixTargets(
  step: FixStep,
  ids: ReadonlyMap<string, FixStep>,
): void {
  for (const id of step.verifies ?? []) {
    if (
      step.phase !== 'verify' ||
      !ids.has(id) ||
      ids.get(id)?.phase === 'verify'
    ) {
      throw new Error(
        `Invalid repair verification. Where: ${step.id}. Saw ${id}; wanted a registered repair or build phase. Fix: correct the verification target.`,
      )
    }
  }
  for (const id of step.dependsOn ?? []) {
    if (!ids.has(id) || id === step.id) {
      throw new Error(
        `Invalid repair dependency. Where: ${step.id}. Saw ${id}; wanted a different registered phase. Fix: correct the dependency registration.`,
      )
    }
  }
}

function visitFixStep(
  step: FixStep,
  ids: ReadonlyMap<string, FixStep>,
  ordered: FixStep[],
  visited: Set<string>,
  visiting: Set<string>,
  visit: (step: FixStep) => void,
): void {
  if (visited.has(step.id)) {
    return
  }
  if (visiting.has(step.id)) {
    throw new Error(
      `Cyclic repair dependency. Where: ${step.id}. Saw a dependency cycle; wanted an acyclic repair plan. Fix: remove the circular dependency.`,
    )
  }
  visiting.add(step.id)
  for (const dependency of step.dependsOn ?? []) {
    visit(ids.get(dependency)!)
  }
  visiting.delete(step.id)
  visited.add(step.id)
  ordered.push(step)
}
