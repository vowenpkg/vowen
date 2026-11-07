import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { isScalar, isSeq, parseDocument } from 'yaml'
import type {
  RunnerImageLocation,
  RunnerImagePolicy,
  RunnerImageRole,
} from './runner-images.mts'

export interface RunnerWorkflowChange {
  file: string
  before: string
  after: string
}

function runnerScalarContains(value: string, label: string): boolean {
  return (
    value === label ||
    (value.startsWith('${{') &&
      value.endsWith('}}') &&
      new RegExp(`(['"])${label.replaceAll('.', '\\.')}\\1`, 'u').test(value))
  )
}

function runnerLocationNode(
  document: ReturnType<typeof parseDocument>,
  location: RunnerImageLocation,
  role: RunnerImageRole,
) {
  const arrayIndex = location.path.findIndex(part => typeof part === 'number')
  if (arrayIndex < 0) {
    return document.getIn(location.path, true)
  }
  const prefix = location.path.slice(0, arrayIndex)
  const suffix = location.path.slice(arrayIndex + 1)
  const array = document.getIn(prefix, true)
  if (!isSeq(array)) {
    return undefined
  }
  const labels = [role.label, ...role.aliases, ...(role.previousLabels ?? [])]
  const matches = Array.from(array.items.keys()).flatMap(index => {
    const node = document.getIn([...prefix, index, ...suffix], true)
    return isScalar(node) &&
      typeof node.value === 'string' &&
      labels.some(label => runnerScalarContains(node.value as string, label))
      ? [node]
      : []
  })
  if (matches.length > 1) {
    throw new Error(
      `Runner selector is ambiguous. Where: ${location.file}. Saw multiple ${location.role} matrix entries; wanted one managed baseline. Fix: identify the intended baseline before updating.`,
    )
  }
  return matches[0]
}

export function runnerWorkflowPolicyProblems(
  source: string,
  file: string,
  policy: RunnerImagePolicy,
): string[] {
  const document = parseDocument(source)
  if (document.errors.length) {
    return [`${file}: invalid YAML`]
  }
  const problems: string[] = []
  const locations = policy.locations.filter(entry => entry.file === file)
  for (let index = 0, { length } = locations; index < length; index++) {
    const location = locations[index]!
    const role = policy.roles[location.role]
    if (!role) {
      continue
    }
    const node = runnerLocationNode(document, location, role)
    if (!isScalar(node) || typeof node.value !== 'string') {
      continue
    }
    if (
      (role.previousLabels ?? []).some(
        label =>
          label !== role.label &&
          runnerScalarContains(node.value as string, label),
      )
    ) {
      problems.push(
        `${file}: managed ${location.role} baseline must use ${role.label}`,
      )
    }
  }
  return problems
}

export function runnerWorkflowFiles(root: string): string[] {
  const files: string[] = []
  function visit(directory: string): void {
    if (!existsSync(directory)) {
      return
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(file)
      } else if (
        entry.isFile() &&
        /\.ya?ml$/u.test(entry.name) &&
        normalizePath(file).includes('/.github/workflows/')
      ) {
        files.push(file)
      }
    }
  }
  const template = path.join(root, 'template')
  if (existsSync(template)) {
    visit(template)
  }
  if (!existsSync(template)) {
    visit(path.join(root, '.github/workflows'))
  } else {
    const live = path.join(root, '.github/workflows')
    if (existsSync(live)) {
      for (const entry of readdirSync(live, { withFileTypes: true })) {
        if (
          entry.isFile() &&
          existsSync(
            path.join(
              template,
              'preset/universal/.github/workflows',
              entry.name,
            ),
          )
        ) {
          files.push(path.join(live, entry.name))
        }
      }
    }
  }
  return files
}

export function rewriteRunnerWorkflow(
  source: string,
  file: string,
  before: RunnerImagePolicy,
  after: RunnerImagePolicy,
): string {
  const document = parseDocument(source)
  if (document.errors.length) {
    throw new Error(
      `Runner workflow is invalid. Where: ${file}. Saw YAML parse errors; wanted a valid workflow. Fix: repair YAML before updating runners.`,
    )
  }
  const changes: Array<{ start: number; end: number; value: string }> = []
  const locations = before.locations.filter(entry => entry.file === file)
  for (let index = 0, { length } = locations; index < length; index++) {
    const location = locations[index]!
    const prior = before.roles[location.role]
    const next = after.roles[location.role]
    if (!prior || !next) {
      throw new Error(
        `Runner role is missing. Where: ${file}. Saw ${location.role}; wanted a canonical role. Fix: repair the runner policy.`,
      )
    }
    const node = runnerLocationNode(document, location, prior)
    if (!isScalar(node) || typeof node.value !== 'string' || !node.range) {
      continue
    }
    const { 0: start, 1: end } = node.range
    let value = source.slice(start, end)
    for (const label of [
      prior.label,
      ...prior.aliases,
      ...(prior.previousLabels ?? []),
    ]) {
      if (node.value === label) {
        value = value.replace(label, () => next.label)
      } else if (node.value.startsWith('${{') && node.value.endsWith('}}')) {
        const pattern = new RegExp(
          `(['"])${label.replaceAll('.', '\\.')}\\1`,
          'gu',
        )
        value = value.replace(
          pattern,
          match => `${match[0]}${next.label}${match[0]}`,
        )
      }
    }
    if (value !== source.slice(start, end)) {
      changes.push({ start, end, value })
    }
  }
  let output = source
  const orderedChanges = changes.toSorted(
    (left, right) => right.start - left.start,
  )
  for (let index = 0, { length } = orderedChanges; index < length; index++) {
    const change = orderedChanges[index]!
    output =
      output.slice(0, change.start) + change.value + output.slice(change.end)
  }
  return output
}

export function planRunnerWorkflowChanges(
  root: string,
  before: RunnerImagePolicy,
  after: RunnerImagePolicy,
): RunnerWorkflowChange[] {
  return runnerWorkflowFiles(root).flatMap(file => {
    const normalized = normalizePath(file)
    const relative = normalized.slice(normalized.lastIndexOf('/.github/') + 1)
    const source = readFileSync(file, 'utf8')
    const updated = rewriteRunnerWorkflow(source, relative, before, after)
    return source === updated ? [] : [{ file, before: source, after: updated }]
  })
}
