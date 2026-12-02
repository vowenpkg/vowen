import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseGitmodules } from '../../git/modules.mts'
import { formatHeaderLine, parseBlocks } from '../../gitmodules/hash.mts'

export interface CatalogGitSubmodule {
  integrity?: string | undefined
  origin: 'git'
  ref: string
  repository: string
  sha: string
  submodule: {
    path: string
    shallow: true
    sparse: readonly string[]
    verify?: string | undefined
  }
  version?: string | undefined
  versionDate?: string | undefined
}

export interface GitSubmodulePlan {
  changes: string[]
  text: string
}

export function isCatalogGitSubmodule(
  tool: unknown,
): tool is CatalogGitSubmodule {
  if (!tool || typeof tool !== 'object') {
    return false
  }
  const value = tool as Partial<CatalogGitSubmodule>
  return value.origin === 'git' && value.submodule !== undefined
}

export function findGitmodules(manifestPath: string): string | undefined {
  let directory = path.dirname(path.resolve(manifestPath))
  for (;;) {
    const candidate = path.join(directory, '.gitmodules')
    if (existsSync(candidate)) {
      return candidate
    }
    const parent = path.dirname(directory)
    if (parent === directory) {
      return undefined
    }
    directory = parent
  }
}

function expectedHeader(name: string, tool: CatalogGitSubmodule): string {
  if (!tool.version || !tool.versionDate) {
    throw new Error(
      `${name}: Git submodule tools require version and versionDate`,
    )
  }
  const match = /^sha256:([0-9a-f]{64})$/.exec(tool.integrity ?? '')
  if (!match) {
    throw new Error(`${name}: Git submodule tools require sha256 integrity`)
  }
  return formatHeaderLine(
    `# ${name}-v${tool.version}`,
    tool.versionDate,
    match[1]!,
  )
}

function setField(
  lines: string[],
  start: number,
  end: number,
  key: string,
  value: string,
): void {
  const pattern = new RegExp(`^\\s*${key}\\s*=`)
  for (let i = start + 1; i < end; i += 1) {
    if (pattern.test(lines[i]!)) {
      lines[i] = `\t${key} = ${value}`
      return
    }
  }
  lines.splice(end, 0, `\t${key} = ${value}`)
}

function deleteField(
  lines: string[],
  start: number,
  end: number,
  key: string,
): void {
  const pattern = new RegExp(`^\\s*${key}\\s*=`)
  for (let i = end - 1; i > start; i -= 1) {
    if (pattern.test(lines[i]!)) {
      lines.splice(i, 1)
    }
  }
}

export function planGitSubmodule(
  text: string,
  name: string,
  tool: CatalogGitSubmodule,
): GitSubmodulePlan {
  const expectedSparse = tool.submodule.sparse.join(' ')
  const expectedVerify = tool.submodule.verify
  const header = expectedHeader(name, tool)
  const entries = parseGitmodules(text).filter(
    entry =>
      entry.name === tool.submodule.path || entry.path === tool.submodule.path,
  )
  if (entries.length !== 1) {
    throw new Error(
      `${name}: expected one .gitmodules entry at ${tool.submodule.path}; saw ${entries.length}`,
    )
  }
  const entry = entries[0]!
  const changes: string[] = []
  if (entry.url !== tool.repository) {
    changes.push('repository URL')
  }
  if (entry.branch !== tool.ref) {
    changes.push('release ref')
  }
  if (entry.ref !== tool.sha) {
    changes.push('commit SHA')
  }
  if (!entry.shallow) {
    changes.push('shallow checkout')
  }
  if (entry.sparse !== expectedSparse) {
    changes.push('sparse checkout')
  }
  if (entry.verify !== expectedVerify) {
    changes.push('verification command')
  }
  const currentHeader =
    entry.headerPrefix && entry.headerSha
      ? formatHeaderLine(entry.headerPrefix, entry.headerDate, entry.headerSha)
      : undefined
  if (currentHeader !== header) {
    changes.push('version, date, or archive hash')
  }
  if (changes.length === 0) {
    return { changes, text }
  }

  const lines = text.split(/\r?\n/)
  const start = entry.line - 1
  let end = lines.findIndex(
    (line, index) => index > start && /^\s*\[submodule\s+"/.test(line),
  )
  if (end === -1) {
    end = lines.length
  }
  setField(lines, start, end, 'path', tool.submodule.path)
  setField(lines, start, end, 'url', tool.repository)
  setField(lines, start, end, 'branch', tool.ref)
  setField(lines, start, end, 'ref', tool.sha)
  setField(lines, start, end, 'shallow', 'true')
  setField(lines, start, end, 'sparse-checkout', expectedSparse)
  if (expectedVerify !== undefined) {
    setField(lines, start, end, 'verify', expectedVerify)
  } else {
    deleteField(lines, start, lines.length, 'verify')
  }
  const reparsed = parseBlocks(lines).find(
    block =>
      block.name === tool.submodule.path || block.path === tool.submodule.path,
  )!
  if (reparsed.headerLine === undefined) {
    lines.splice(reparsed.openLine, 0, header)
  } else {
    lines[reparsed.headerLine] = header
  }
  return { changes, text: lines.join('\n') }
}

export function reconcileGitSubmodules(
  manifestPath: string,
  tools: Readonly<Record<string, unknown>>,
  options?: { apply?: boolean | undefined } | undefined,
): Array<{ changes: string[]; name: string }> {
  const { apply = false } = { __proto__: null, ...options } as {
    apply?: boolean | undefined
  }
  const selected = Object.entries(tools).filter(
    (entry): entry is [string, CatalogGitSubmodule] =>
      isCatalogGitSubmodule(entry[1]),
  )
  if (selected.length === 0) {
    return []
  }
  const gitmodulesPath = findGitmodules(manifestPath)
  if (!gitmodulesPath) {
    throw new Error(
      `Git submodule catalog entries require a repository .gitmodules file`,
    )
  }
  let text = readFileSync(gitmodulesPath, 'utf8')
  const plans: Array<{ changes: string[]; name: string }> = []
  for (const [name, tool] of selected) {
    const plan = planGitSubmodule(text, name, tool)
    if (plan.changes.length > 0) {
      plans.push({ changes: plan.changes, name })
    }
    text = plan.text
  }
  if (apply && plans.length > 0) {
    writeFileSync(gitmodulesPath, text)
  }
  return plans
}
