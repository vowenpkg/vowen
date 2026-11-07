import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { defaultIgnore } from '@fleet/lib-stable/globs/defaults'
import { parseSync } from 'rolldown/utils'
import { findRepoFixPreviewInitializer } from './preview.mts'

import { isCascadeMirrorPath } from '../fs/cascade-mirror-scope.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { isNeverGated } from '../lint/format-scope.mts'
import type {
  FixContext,
  FixMissingHandler,
  FixPhase,
  FixStep,
} from './plan.mts'

export interface RepoFixStep {
  readonly dependsOn?: readonly string[] | undefined
  readonly id: string
  readonly missingHandler?: FixMissingHandler | undefined
  readonly outputs?: readonly string[] | undefined
  readonly phase: FixPhase
  readonly prepareWrites?:
    | ((context: FixContext) => readonly string[] | Promise<readonly string[]>)
    | undefined
  readonly selector?: string | undefined
  readonly files: readonly string[]
  readonly verifies?: readonly string[] | undefined
  readonly run: (context: FixContext) => number | Promise<number>
  readonly writes?: readonly string[] | undefined
}

export interface RepoFixRegistration {
  readonly fixSteps: RepoFixStep[]
  readonly missingHandlers?:
    | ((
        context: FixContext,
      ) => readonly FixMissingHandler[] | Promise<readonly FixMissingHandler[]>)
    | undefined
}

export interface RepoFixPreview {
  readonly dependsOn?: readonly string[] | undefined
  readonly files?: readonly string[] | undefined
  readonly id: string
  readonly outputs?: readonly string[] | undefined
  readonly phase: FixPhase
  readonly selector: string
}

export function repoFixEntry(root: string): string {
  return path.join(root, 'scripts', 'repo', 'fix', 'index.mts')
}

export async function loadRepoFixPreview(
  context: FixContext,
): Promise<FixStep[]> {
  const entry = repoFixEntry(context.root)
  if (!existsSync(entry)) {
    return []
  }
  const preview = readRepoFixPreview(readFileSync(entry, 'utf8'))
  const candidates = await collectRepoFixPreviewCandidates(context, preview)
  const selected = selectRepoFixPreviewSteps(context.root, preview, candidates)
  return selected.map(step => ({
    __proto__: null,
    ...(step.dependsOn ? { dependsOn: step.dependsOn } : {}),
    id: step.id,
    ...(step.outputs ? { outputs: step.outputs } : {}),
    phase: step.phase,
    run: () => 0,
  }))
}

export function readRepoFixPreview(source: string): RepoFixPreview[] {
  const parsed = parseSync('scripts/repo/fix/index.mts', source)
  if (parsed.errors.length) {
    throw new Error(
      'Repository repair preview is invalid. Where: scripts/repo/fix/index.mts. Saw invalid TypeScript; wanted parseable static metadata. Fix: correct the extension source.',
    )
  }
  const value = findRepoFixPreviewInitializer(parsed.program.body as unknown[])
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value) || !value.every(isRepoFixPreview)) {
    throw new Error(
      'Repository repair preview is invalid. Where: scripts/repo/fix/index.mts. Saw invalid preview metadata; wanted IDs, phases, and selectors. Fix: correct fixPreview.',
    )
  }
  return value
}

function isRepoFixPreview(value: unknown): value is RepoFixPreview {
  if (!value || typeof value !== 'object') {
    return false
  }
  const step = value as Partial<RepoFixPreview>
  return (
    typeof step.id === 'string' &&
    ['repair', 'generate', 'synchronize', 'build', 'verify'].includes(
      String(step.phase),
    ) &&
    typeof step.selector === 'string' &&
    (step.files === undefined ||
      (Array.isArray(step.files) && step.files.every(isRepoFixPath))) &&
    isRepoFixIdList(step.dependsOn) &&
    (step.outputs === undefined ||
      (Array.isArray(step.outputs) && step.outputs.every(isRepoFixPath)))
  )
}

function isRepoFixRegistration(value: unknown): value is RepoFixRegistration {
  if (value === null || typeof value !== 'object' || !('fixSteps' in value)) {
    return false
  }
  return (
    Array.isArray(value.fixSteps) &&
    value.fixSteps.every(isRepoFixStep) &&
    (!('missingHandlers' in value) ||
      value.missingHandlers === undefined ||
      typeof value.missingHandlers === 'function')
  )
}

function isRepoFixStep(value: unknown): value is RepoFixStep {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as Partial<RepoFixStep>
  return (
    isRepoFixIdentity(item) &&
    isRepoFixExecution(item) &&
    isRepoFixReferences(item)
  )
}

function isRepoFixIdentity(item: Partial<RepoFixStep>): boolean {
  return (
    typeof item.id === 'string' &&
    item.id.startsWith('repo:') &&
    item.id.length > 'repo:'.length &&
    ['repair', 'generate', 'synchronize', 'build', 'verify'].includes(
      String(item.phase),
    )
  )
}

function isRepoFixExecution(item: Partial<RepoFixStep>): boolean {
  return (
    typeof item.run === 'function' &&
    Array.isArray(item.files) &&
    item.files.length > 0 &&
    item.files.every(isRepoFixPath)
  )
}

function isRepoFixReferences(item: Partial<RepoFixStep>): boolean {
  return (
    isRepoFixIdList(item.dependsOn) &&
    (item.prepareWrites === undefined ||
      typeof item.prepareWrites === 'function') &&
    (item.outputs === undefined ||
      (Array.isArray(item.outputs) && item.outputs.every(isRepoFixPath))) &&
    (item.selector === undefined || typeof item.selector === 'string') &&
    isRepoFixIdList(item.verifies, { requiresRepoPrefix: true })
  )
}

function isRepoFixIdList(
  value: unknown,
  options: { readonly requiresRepoPrefix?: boolean | undefined } = {},
): boolean {
  const config = { __proto__: null, ...options }
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        id =>
          typeof id === 'string' &&
          id.length > 0 &&
          (!config.requiresRepoPrefix || id.startsWith('repo:')),
      ))
  )
}

function isRepoFixPath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.length > 0 &&
    !path.isAbsolute(file) &&
    !normalizePath(file).split('/').includes('..')
  )
}

export async function loadRepoFixSteps(
  context: FixContext,
  options: {
    load?: ((url: string) => Promise<unknown>) | undefined
    collect?: ((patterns: readonly string[]) => Promise<string[]>) | undefined
  } = {},
): Promise<FixStep[]> {
  const config = { __proto__: null, ...options }
  const loaded = await loadRepoFixRegistration(context, config)
  if (!loaded) {
    return []
  }
  const result: FixStep[] = []
  const candidates = await collectRepoFixCandidates(context, loaded, config)
  const selected = selectRepoFixSteps(context, loaded.fixSteps, candidates)
  for (const step of selected) {
    const files = matchingRepoFixFiles(candidates, step)
    const writes = matchingRepoFixWrites(files, step)
    result.push({
      ...(step.dependsOn ? { dependsOn: step.dependsOn } : {}),
      id: step.id,
      ...(step.missingHandler ? { missingHandler: step.missingHandler } : {}),
      ...(step.outputs ? { outputs: step.outputs } : {}),
      phase: step.phase,
      verifies: step.verifies,
      ...(step.prepareWrites
        ? {
            prepareWrites: nextContext =>
              step.prepareWrites!({ ...nextContext, files }),
          }
        : {}),
      run: nextContext => step.run({ ...nextContext, files }),
      ...(writes.length ? { writes } : {}),
    })
  }
  return result
}

export async function collectRepoFixMissingHandlers(
  context: FixContext,
  options: {
    load?: ((url: string) => Promise<unknown>) | undefined
  } = {},
): Promise<FixMissingHandler[]> {
  const loaded = await loadRepoFixRegistration(context, options)
  const missingHandlers = await loaded?.missingHandlers?.(context)
  const result: FixMissingHandler[] = []
  for (
    let index = 0, length = missingHandlers?.length ?? 0;
    index < length;
    index += 1
  ) {
    const missingHandler = missingHandlers![index]!
    if (!isFixMissingHandler(missingHandler)) {
      throw new Error(
        'Repository repair finding is invalid. Where: scripts/repo/fix/index.mts. Saw an invalid missing-handler record; wanted a check ID, locations, and handler module. Fix: normalize the scanner finding before registration.',
      )
    }
    result.push(missingHandler)
  }
  return result
}

function selectRepoFixSteps(
  context: FixContext,
  steps: readonly RepoFixStep[],
  candidates: readonly string[],
): RepoFixStep[] {
  const byId = new Map(steps.map(step => [step.id, step]))
  const selected = new Set<RepoFixStep>()
  function add(step: RepoFixStep): void {
    if (selected.has(step)) {
      return
    }
    selected.add(step)
    for (const id of step.dependsOn ?? []) {
      const dependency = byId.get(id)
      if (dependency) {
        add(dependency)
      }
    }
  }
  for (const step of steps) {
    const files = matchingRepoFixFiles(candidates, step)
    if (shouldRunRepoFixStep(context, step, files)) {
      add(step)
    }
  }
  return steps.filter(step => selected.has(step))
}

async function loadRepoFixRegistration(
  context: FixContext,
  config: { load?: ((url: string) => Promise<unknown>) | undefined },
): Promise<RepoFixRegistration | undefined> {
  const entry = repoFixEntry(context.root)
  if (context.dryRun || !existsSync(entry)) {
    return undefined
  }
  const relative = normalizePath(
    path.relative(realpathSync(context.root), realpathSync(entry)),
  )
  if (relative.startsWith('../') || path.isAbsolute(relative)) {
    throw new Error(
      'Repository repair entry escapes its checkout. Where: scripts/repo/fix/index.mts. Saw an external target; wanted repository source. Fix: remove the external link.',
    )
  }
  const loaded = await (config.load ?? (url => import(url)))(
    pathToFileURL(entry).href,
  )
  if (!isRepoFixRegistration(loaded)) {
    throw new Error(
      'Repository repair registration is invalid. Where: scripts/repo/fix/index.mts. Saw an invalid export; wanted typed fixSteps with repo IDs, file patterns, and run functions. Fix: correct the extension.',
    )
  }
  return loaded
}

function isFixMissingHandler(value: unknown): value is FixMissingHandler {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as Partial<FixMissingHandler>
  return (
    typeof item.checkId === 'string' &&
    item.checkId.length > 0 &&
    Array.isArray(item.locations) &&
    item.locations.every(location => typeof location === 'string') &&
    typeof item.reason === 'string' &&
    item.reason.length > 0 &&
    typeof item.suggestedHandler === 'string' &&
    item.suggestedHandler.length > 0
  )
}

async function collectRepoFixCandidates(
  context: FixContext,
  loaded: RepoFixRegistration,
  config: {
    collect?: ((patterns: readonly string[]) => Promise<string[]>) | undefined
  },
): Promise<readonly string[]> {
  if (!context.all) {
    return context.files
  }
  const options = { __proto__: null, ...config }
  const collect =
    options.collect ??
    (patterns =>
      collectTrackedFiles(patterns, { cwd: context.root, dot: true }))
  return collect([...new Set(loaded.fixSteps.flatMap(step => step.files))])
}

function matchingRepoFixFiles(
  candidates: readonly string[],
  step: RepoFixStep,
): string[] {
  return candidates.filter(
    file =>
      !isNeverGated(file) &&
      !isCascadeMirrorPath(file) &&
      !defaultIgnore.some(
        pattern =>
          path.matchesGlob(file, pattern) ||
          path.matchesGlob(file, `${pattern}/**`),
      ) &&
      step.files.some(pattern =>
        path.matchesGlob(file, normalizePath(pattern)),
      ),
  )
}

function matchingRepoFixPreviewFiles(
  candidates: readonly string[],
  step: RepoFixPreview,
): string[] {
  return candidates.filter(
    file =>
      !isNeverGated(file) &&
      !isCascadeMirrorPath(file) &&
      !defaultIgnore.some(
        pattern =>
          path.matchesGlob(file, pattern) ||
          path.matchesGlob(file, `${pattern}/**`),
      ) &&
      (step.files ?? []).some(pattern =>
        path.matchesGlob(file, normalizePath(pattern)),
      ),
  )
}

function matchingRepoFixWrites(
  files: readonly string[],
  step: RepoFixStep,
): string[] {
  return files.filter(file =>
    (step.writes ?? []).some(pattern =>
      path.matchesGlob(file, normalizePath(pattern)),
    ),
  )
}

async function collectRepoFixPreviewCandidates(
  context: FixContext,
  preview: readonly RepoFixPreview[],
): Promise<readonly string[]> {
  if (!context.all) {
    return context.files
  }
  return collectTrackedFiles(
    [...new Set(preview.flatMap(step => step.files ?? []))],
    { cwd: context.root, dot: true },
  )
}

function selectRepoFixPreviewSteps(
  root: string,
  steps: readonly RepoFixPreview[],
  candidates: readonly string[],
): RepoFixPreview[] {
  const byId = new Map(steps.map(step => [step.id, step]))
  const selected = new Set<RepoFixPreview>()
  function add(step: RepoFixPreview): void {
    if (selected.has(step)) {
      return
    }
    selected.add(step)
    for (const id of step.dependsOn ?? []) {
      const dependency = byId.get(id)
      if (dependency) {
        add(dependency)
      }
    }
  }
  for (const step of steps) {
    const files = matchingRepoFixPreviewFiles(candidates, step)
    if (
      files.length > 0 ||
      (step.outputs ?? []).some(output => !existsSync(path.join(root, output)))
    ) {
      add(step)
    }
  }
  return steps.filter(step => selected.has(step))
}

function shouldRunRepoFixStep(
  context: FixContext,
  step: RepoFixStep,
  files: readonly string[],
): boolean {
  return (
    files.length > 0 ||
    (step.outputs ?? []).some(
      output => !existsSync(path.join(context.root, output)),
    ) ||
    (context.repoOnly && step.prepareWrites !== undefined)
  )
}
