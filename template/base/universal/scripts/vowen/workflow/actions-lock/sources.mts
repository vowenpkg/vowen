import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

import {
  parseActionsLockManifestYaml,
  parseCompositeActionManifestUses,
  parseWorkflowManifestUses,
} from './manifests.mts'
import { parseActionReference } from './refs.mts'
import type { ActionsReference } from './types.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export type WorkflowSourceRole =
  | 'step'
  | 'composite-step'
  | 'reusable-workflow'
  | 'local-action'

export interface WorkflowSource {
  readonly workflowPath: string
  readonly sourcePath: string
  readonly role: WorkflowSourceRole
  readonly raw: string
  readonly reference: ActionsReference
}

const maximumGraphNodes = 10_000
const maximumFileBytes = 1024 * 1024
const workflowDirectory = '.github/workflows'

export interface WorkflowSourceDiscovery {
  readonly sources: readonly WorkflowSource[]
  readonly inputPaths: readonly string[]
}

export function discoverWorkflowSources(
  repositoryRoot: string,
  workflowPathInput: string,
): WorkflowSourceDiscovery {
  const rootPath = realpathSync(repositoryRoot)
  const result: WorkflowSource[] = []
  const seenWorkflows = new Set<string>()
  const activeFiles = new Set<string>()
  const inputPaths = new Set<string>()
  const compositeSeen = new Set<string>()
  let visitedNodes = 0

  function readYaml(relativePath: string): unknown {
    const normalized = normalizeRepositoryPath(relativePath)
    inputPaths.add(normalized)
    const absolutePath = path.resolve(rootPath, normalized)
    assertContained(rootPath, absolutePath, normalized)
    const resolvedPath = realpathSync(absolutePath)
    if (!resolvedPath) {
      throw new Error(`workflow source does not exist: ${normalized}`)
    }
    assertContained(rootPath, resolvedPath, normalized)
    if (!lstatSync(absolutePath).isFile()) {
      throw new Error(`workflow source is not a regular file: ${normalized}`)
    }
    if (statSync(resolvedPath).size > maximumFileBytes) {
      throw new Error(
        `workflow source exceeds the ${maximumFileBytes}-byte limit: ${normalized}`,
      )
    }
    const source = readFileSync(resolvedPath, 'utf8')
    if (Buffer.byteLength(source, 'utf8') > maximumFileBytes) {
      throw new Error(
        `workflow source exceeds the ${maximumFileBytes}-byte limit: ${normalized}`,
      )
    }
    return parseActionsLockManifestYaml(source, normalized)
  }

  function visitWorkflow(
    workflowRelativePath: string,
    definingWorkflowPath: string,
  ): void {
    const workflowPath = normalizeRepositoryPath(workflowRelativePath)
    const marker = `${workflowPath}\u0000${definingWorkflowPath}`
    if (activeFiles.has(marker)) {
      throw new Error(`workflow source cycle includes ${workflowPath}`)
    }
    if (seenWorkflows.has(marker)) {
      return
    }
    inputPaths.add(workflowPath)
    visitNode(workflowPath)
    activeFiles.add(marker)
    seenWorkflows.add(marker)
    const root = readYaml(workflowPath)
    const parsedUses = parseWorkflowManifestUses(root, workflowPath)
    for (let index = 0; index < parsedUses.stepCount; index += 1) {
      visitNode(workflowPath)
    }
    for (const use of parsedUses.uses) {
      if (use.role === 'reusable-workflow') {
        visitReusableWorkflow(use.raw, workflowPath, definingWorkflowPath)
      } else {
        visitStep(use.raw, workflowPath, definingWorkflowPath)
      }
    }
    activeFiles.delete(marker)
  }

  function visitReusableWorkflow(
    raw: string,
    sourcePath: string,
    definingWorkflowPath: string,
  ): void {
    const reference = parseActionReference(raw)
    if (reference.kind === 'invalid') {
      throw invalidReference(raw, reference.reason)
    }
    if (
      reference.kind === 'local-reusable-workflow' ||
      (reference.kind === 'same-repository' &&
        isWorkflowPath(reference.subpath!))
    ) {
      const localPath =
        reference.kind === 'local-reusable-workflow'
          ? resolveLocalPath(reference.subpath!)
          : normalizeWorkflowPath(reference.subpath!)
      result.push({
        workflowPath: definingWorkflowPath,
        sourcePath,
        role: 'reusable-workflow',
        raw,
        reference,
      })
      visitWorkflow(localPath, localPath)
      return
    }
    if (reference.kind === 'reusable-workflow') {
      result.push({
        workflowPath: definingWorkflowPath,
        sourcePath,
        role: 'reusable-workflow',
        raw,
        reference,
      })
      return
    }
    throw new Error(`job uses must name a reusable workflow: ${raw}`)
  }

  function visitStep(
    raw: string,
    sourcePath: string,
    definingWorkflowPath: string,
  ): void {
    const reference = parseActionReference(raw)
    if (reference.kind === 'invalid') {
      throw invalidReference(raw, reference.reason)
    }
    const role = reference.kind === 'same-repository' ? 'local-action' : 'step'
    result.push({
      workflowPath: definingWorkflowPath,
      sourcePath,
      role,
      raw,
      reference,
    })
    if (reference.kind === 'same-repository') {
      visitComposite(reference.subpath!, definingWorkflowPath)
    }
  }

  function visitComposite(
    actionDirectory: string,
    definingWorkflowPath: string,
  ): void {
    const directory = normalizeRepositoryPath(actionDirectory)
    const marker = `composite:${definingWorkflowPath}:${directory}`
    if (activeFiles.has(marker)) {
      throw new Error(`composite action cycle includes ${directory}`)
    }
    if (compositeSeen.has(marker)) {
      return
    }
    activeFiles.add(marker)
    compositeSeen.add(marker)
    const manifestPath = findActionManifest(directory)
    visitNode(manifestPath)
    const manifest = readYaml(manifestPath)
    inputPaths.add(manifestPath)
    const parsedUses = parseCompositeActionManifestUses(manifest, manifestPath)
    for (let index = 0; index < parsedUses.stepCount; index += 1) {
      visitNode(manifestPath)
    }
    for (const use of parsedUses.uses) {
      const raw = use.raw
      const reference = parseActionReference(raw)
      if (reference.kind === 'invalid') {
        throw invalidReference(raw, reference.reason)
      }
      result.push({
        workflowPath: definingWorkflowPath,
        sourcePath: manifestPath,
        role: use.role,
        raw,
        reference,
      })
      if (reference.kind === 'same-repository') {
        visitComposite(reference.subpath!, definingWorkflowPath)
      }
    }
    activeFiles.delete(marker)
  }

  function findActionManifest(directory: string): string {
    const absoluteDirectory = path.resolve(rootPath, directory)
    assertContained(rootPath, absoluteDirectory, directory)
    let resolvedDirectory: string
    try {
      resolvedDirectory = realpathSync(absoluteDirectory)
    } catch {
      throw new Error(`local action directory does not exist: ${directory}`)
    }
    assertContained(rootPath, resolvedDirectory, directory)
    for (const name of ['action.yml', 'action.yaml']) {
      const candidate = path.join(directory, name)
      try {
        const absoluteCandidate = path.resolve(rootPath, candidate)
        const resolved = realpathSync(absoluteCandidate)
        assertContained(rootPath, resolved, candidate)
        if (lstatSync(absoluteCandidate).isFile()) {
          return candidate
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }
      }
    }
    throw new Error(`local action manifest is missing: ${directory}/action.yml`)
  }

  function visitNode(where: string): void {
    visitedNodes += 1
    if (visitedNodes > maximumGraphNodes) {
      throw new Error(
        `workflow source graph exceeds the ${maximumGraphNodes}-node limit at ${where}`,
      )
    }
  }

  const normalizedWorkflowPath = normalizeWorkflowPath(workflowPathInput)
  visitWorkflow(normalizedWorkflowPath, normalizedWorkflowPath)
  return { sources: result, inputPaths: [...inputPaths].toSorted() }
}

export function discoverWorkflowInputFiles(
  repositoryRoot: string,
  workflowPath: string,
): readonly string[] {
  return discoverWorkflowSources(repositoryRoot, workflowPath).inputPaths
}

function normalizeWorkflowPath(value: string): string {
  const normalized = normalizeRepositoryPath(value)
  if (
    !normalized.startsWith(`${workflowDirectory}/`) ||
    (!normalized.endsWith('.yml') && !normalized.endsWith('.yaml'))
  ) {
    throw new Error(`invalid workflow path: ${value}`)
  }
  return normalized
}

function normalizeRepositoryPath(value: string): string {
  const normalized = normalizePath(value)
  if (
    !value ||
    normalized !== value ||
    normalized.startsWith('/') ||
    normalized
      .split('/')
      .some(part => !part || part === '.' || part === '..') ||
    /[\\\s\u0000-\u001f?#]/.test(value)
  ) {
    throw new Error(`invalid repository path: ${value}`)
  }
  return normalized
}

function resolveLocalPath(referencePath: string): string {
  return normalizeWorkflowPath(referencePath)
}

function isWorkflowPath(value: string): boolean {
  return (
    value.startsWith(`${workflowDirectory}/`) &&
    (value.endsWith('.yml') || value.endsWith('.yaml'))
  )
}

function assertContained(root: string, target: string, label: string): void {
  const relative = path.relative(root, target)
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`workflow source escapes repository root: ${label}`)
  }
}

function invalidReference(raw: string, reason: string | undefined): Error {
  return new Error(
    `invalid workflow source ${JSON.stringify(raw)}: ${reason ?? 'invalid reference'}`,
  )
}
