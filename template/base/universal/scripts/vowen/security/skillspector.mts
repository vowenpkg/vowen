import { lstat, readdir, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import type { Finding } from '../security.mts'

const MAX_SKILLS = 5000

export interface SkillDiscovery {
  readonly directories: string[]
  readonly incomplete: string[]
}

export interface SkillSpectorRun {
  readonly code: number
  readonly output: string
  readonly skill: string
}

export async function discoverSkillDirectories(
  root: string,
): Promise<SkillDiscovery> {
  const directories: string[] = []
  const incomplete: string[] = []
  if (!existsSync(root)) {
    return { directories, incomplete }
  }
  try {
    if (!(await lstat(root)).isDirectory()) {
      return {
        directories,
        incomplete: [`${root}: skills root is not a directory`],
      }
    }
    if ((await lstat(root)).isSymbolicLink()) {
      return {
        directories,
        incomplete: [`${root}: skills root is a symbolic link`],
      }
    }
  } catch {
    return { directories, incomplete: [`${root}: cannot inspect skills root`] }
  }
  let canonicalRoot: string
  try {
    canonicalRoot = await realpath(root)
  } catch {
    return { directories, incomplete }
  }

  let visitedDirectories = 0
  async function visit(directory: string): Promise<void> {
    visitedDirectories += 1
    if (visitedDirectories > MAX_SKILLS * 20) {
      incomplete.push(`directory count exceeds ${MAX_SKILLS * 20}`)
      return
    }
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      incomplete.push(`${directory}: cannot read directory`)
      return
    }
    if (entries.some(entry => entry.name === 'SKILL.md' && entry.isFile())) {
      const resolvedDirectory = await realpath(directory)
      if (
        resolvedDirectory !== canonicalRoot &&
        !resolvedDirectory.startsWith(`${canonicalRoot}${path.sep}`)
      ) {
        incomplete.push(`${directory}: path escapes skills root`)
        return
      }
      directories.push(resolvedDirectory)
      if (directories.length > MAX_SKILLS) {
        incomplete.push(`skill count exceeds ${MAX_SKILLS}`)
        return
      }
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') {
        continue
      }
      const child = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        incomplete.push(`${child}: symbolic links are not scanned`)
        continue
      }
      if (entry.isDirectory()) {
        await visit(child)
      }
    }
  }

  await visit(canonicalRoot)
  directories.sort()
  incomplete.sort()
  return {
    directories: directories.slice(0, MAX_SKILLS),
    incomplete,
  }
}

function skillspectorFinding(
  issue: unknown,
  skill: string,
): Finding | undefined {
  if (!isPlainObject(issue)) {
    return undefined
  }
  const message = issue['message'] ?? issue['title']
  const location = issue['location']
  if (typeof message !== 'string' || message.length === 0) {
    return undefined
  }
  const file = isPlainObject(location) ? location['file'] : undefined
  const line = isPlainObject(location) ? location['start_line'] : undefined
  const rule = issue['id']
  const severity = issue['severity']
  return {
    file: typeof file === 'string' ? file : skill,
    line: typeof line === 'number' ? line : undefined,
    message,
    rule: typeof rule === 'string' ? rule : undefined,
    severity: typeof severity === 'string' ? severity : undefined,
    tool: 'skillspector',
  }
}

function incompleteFinding(message: string): Finding {
  return { message, tool: 'skillspector' }
}

function parseSkillReport(
  output: string,
  skill: string,
  code: number,
): Finding[] {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    return [
      incompleteFinding(`SkillSpector returned invalid JSON for ${skill}`),
    ]
  }
  if (!isPlainObject(value)) {
    return [
      incompleteFinding(`SkillSpector returned an invalid report for ${skill}`),
    ]
  }
  const issues = value['issues']
  const completeness = value['analysis_completeness']
  if (
    !Array.isArray(issues) ||
    typeof value['execution_successful'] !== 'boolean' ||
    !isPlainObject(completeness) ||
    typeof completeness['is_complete'] !== 'boolean'
  ) {
    return [
      incompleteFinding(
        `SkillSpector returned an incomplete report for ${skill}`,
      ),
    ]
  }
  const findings: Finding[] = []
  for (const issue of issues) {
    const finding = skillspectorFinding(issue, skill)
    if (!finding) {
      return [
        incompleteFinding(
          `SkillSpector returned a malformed issue for ${skill}`,
        ),
      ]
    }
    findings.push(finding)
  }
  if (!value['execution_successful'] || code > 1) {
    findings.push(incompleteFinding(`SkillSpector failed to scan ${skill}`))
  }
  if (!completeness['is_complete']) {
    findings.push(
      incompleteFinding(`SkillSpector coverage is incomplete for ${skill}`),
    )
  }
  return findings
}

export function parseSkillSpectorRuns(output: string): Finding[] {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    return [
      incompleteFinding('SkillSpector returned malformed aggregate output'),
    ]
  }
  if (!isPlainObject(value) || !Array.isArray(value['runs'])) {
    return [
      incompleteFinding('SkillSpector returned malformed aggregate output'),
    ]
  }
  const findings: Finding[] = []
  for (const run of value['runs']) {
    if (
      !isPlainObject(run) ||
      typeof run['skill'] !== 'string' ||
      typeof run['code'] !== 'number' ||
      typeof run['output'] !== 'string'
    ) {
      return [
        incompleteFinding('SkillSpector returned malformed aggregate output'),
      ]
    }
    findings.push(...parseSkillReport(run['output'], run['skill'], run['code']))
  }
  if (Array.isArray(value['incomplete'])) {
    for (const issue of value['incomplete']) {
      if (typeof issue !== 'string') {
        return [
          incompleteFinding('SkillSpector returned malformed discovery data'),
        ]
      }
      findings.push(incompleteFinding(issue))
    }
  }
  return findings.flat()
}
