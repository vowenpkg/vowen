import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import path from 'node:path'
import { parseDocument } from 'yaml'

import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'

const RULES_DIR = '.claude/rules'
const RECEIPT_PATH = '.opencode/.vowen-instructions.generated.json'

export interface RuleSource {
  content: string
  paths: readonly string[] | undefined
  source: string
}

interface RuleReceipt {
  entries: string[]
  owner: 'vowen-harness-adapters'
  schemaVersion: 1
}

export interface RuleInstructionPlan {
  openCodeInstructions: readonly string[]
  rules: readonly RuleSource[]
  scopedRules: readonly RuleSource[]
  unscopedRules: readonly RuleSource[]
}

export interface RuleInstructionReport {
  added: readonly string[]
  scopedRules: readonly { paths: readonly string[]; source: string }[]
  skipped: boolean
}

export function assertAdapterPath(repoRoot: string, relative: string): void {
  const segments = relative.split('/')
  if (
    relative === '' ||
    path.posix.isAbsolute(relative) ||
    segments.some(
      segment => segment === '' || segment === '.' || segment === '..',
    )
  ) {
    throw new TypeError(
      `Adapter path is not a repository-relative path: ${relative}.`,
    )
  }
  let current = repoRoot
  const root = lstatSync(current, { throwIfNoEntry: false })
  if (!root || !root.isDirectory() || root.isSymbolicLink()) {
    throw new TypeError(
      `Adapter repository root is not a real directory: ${repoRoot}.`,
    )
  }
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]!)
    const entry = lstatSync(current, { throwIfNoEntry: false })
    if (!entry) continue
    const last = index === segments.length - 1
    if (
      entry.isSymbolicLink() ||
      (last ? !entry.isFile() : !entry.isDirectory())
    ) {
      throw new TypeError(
        `Adapter path contains a non-regular entry: ${current}.`,
      )
    }
  }
}

function ruleFiles(directory: string, prefix: string): string[] {
  if (!existsSync(directory)) return []
  const result: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) {
      result.push(...ruleFiles(absolute, relative))
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      result.push(relative)
    }
  }
  return result.toSorted()
}

function parseRule(source: string, content: string): RuleSource {
  const lines = content.replaceAll('\r\n', '\n').split('\n')
  if (lines[0] !== '---')
    return { content: content.trim(), paths: undefined, source }
  const end = lines.indexOf('---', 1)
  if (end < 0)
    throw new TypeError(`Rule ${source} has unclosed YAML frontmatter.`)
  const document = parseDocument(lines.slice(1, end).join('\n'), {
    uniqueKeys: true,
  })
  if (document.errors.length > 0) {
    throw new TypeError(`Rule ${source} has invalid YAML frontmatter.`)
  }
  const metadata: unknown = document.toJS()
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    throw new TypeError(`Rule ${source} frontmatter must be an object.`)
  }
  const record = metadata as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'description' && key !== 'paths') {
      throw new TypeError(
        `Rule ${source} has unsupported frontmatter field: ${key}.`,
      )
    }
  }
  const rawPaths = record['paths']
  const paths =
    rawPaths === undefined
      ? undefined
      : typeof rawPaths === 'string'
        ? [rawPaths]
        : Array.isArray(rawPaths) &&
            rawPaths.every(item => typeof item === 'string')
          ? (rawPaths as string[])
          : null
  if (paths === null) {
    throw new TypeError(
      `Rule ${source} has invalid Claude path scope metadata.`,
    )
  }
  return {
    content: lines
      .slice(end + 1)
      .join('\n')
      .trim(),
    paths,
    source,
  }
}

export function relocatePromptLinks(
  prompt: string,
  source: string,
  destination: string,
): string {
  const sourceDir = path.posix.dirname(source)
  const destinationDir = path.posix.dirname(destination)
  return prompt.replace(/\]\(([^)]+)\)/gu, (match, href: string) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/iu.test(href)) return match
    const splitAt = href.search(/[?#]/u)
    const target = splitAt < 0 ? href : href.slice(0, splitAt)
    const suffix = splitAt < 0 ? '' : href.slice(splitAt)
    const resolved = path.posix.normalize(path.posix.join(sourceDir, target))
    if (resolved === '..' || resolved.startsWith('../')) {
      throw new TypeError(
        `Prompt ${source} has a relative link outside the repository: ${href}.`,
      )
    }
    return `](${path.posix.relative(destinationDir, resolved)}${suffix})`
  })
}

export function planRuleInstructionAdapters(
  repoRoot: string,
): RuleInstructionPlan {
  const rules = ruleFiles(path.join(repoRoot, RULES_DIR), RULES_DIR).map(
    source =>
      parseRule(source, readFileSync(path.join(repoRoot, source), 'utf8')),
  )
  const unscopedRules = rules.filter(rule => rule.paths === undefined)
  const scopedRules = rules.filter(rule => rule.paths !== undefined)
  return {
    openCodeInstructions: unscopedRules.map(rule => rule.source),
    rules,
    scopedRules,
    unscopedRules,
  }
}

export function renderCodexRuleInstructions(
  plan: RuleInstructionPlan,
  destination: string,
): string {
  const sections = plan.unscopedRules.map(rule => {
    const body = relocatePromptLinks(rule.content, rule.source, destination)
    return `## ${rule.source}\n\n${body}`
  })
  const scoped = plan.scopedRules.map(
    rule => `- ${rule.source}: ${rule.paths!.join(', ')}`,
  )
  if (scoped.length > 0) {
    sections.push(
      [
        '## Claude-scoped rules require task-specific loading',
        '',
        'Codex does not reproduce Claude `paths` matching. Inspect the reviewed files and read only the scoped rules whose patterns match those files:',
        ...scoped,
      ].join('\n'),
    )
  }
  return sections.length > 0
    ? `## Shared vowen instructions\n\n${sections.join('\n\n')}`
    : ''
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readReceipt(repoRoot: string): RuleReceipt {
  const target = path.join(repoRoot, RECEIPT_PATH)
  if (!existsSync(target)) {
    return { entries: [], owner: 'vowen-harness-adapters', schemaVersion: 1 }
  }
  if (!lstatSync(target).isFile()) {
    throw new TypeError(
      `Rule adapter receipt is not a regular file: ${target}.`,
    )
  }
  const parsed: unknown = JSON.parse(readFileSync(target, 'utf8'))
  if (
    !isPlainObject(parsed) ||
    parsed['schemaVersion'] !== 1 ||
    parsed['owner'] !== 'vowen-harness-adapters' ||
    !Array.isArray(parsed['entries']) ||
    !parsed['entries'].every(
      entry =>
        typeof entry === 'string' &&
        entry.startsWith(`${RULES_DIR}/`) &&
        entry.endsWith('.md') &&
        !entry
          .split('/')
          .some(
            segment => segment === '' || segment === '.' || segment === '..',
          ),
    )
  ) {
    throw new TypeError(`Rule adapter receipt is invalid: ${target}.`)
  }
  return parsed as unknown as RuleReceipt
}

function removeOne(values: string[], value: string): void {
  const index = values.indexOf(value)
  if (index >= 0) values.splice(index, 1)
}

export function writeOpenCodeRuleInstructions(
  repoRoot: string,
  options?: { preservedPaths?: ReadonlySet<string> | undefined } | undefined,
): RuleInstructionReport {
  const plan = planRuleInstructionAdapters(repoRoot)
  const configPath = path.join(repoRoot, 'opencode.json')
  const preserved = options?.preservedPaths
  if (preserved?.has(RECEIPT_PATH) || preserved?.has('opencode.json')) {
    return {
      added: [],
      scopedRules: plan.scopedRules.map(({ paths, source }) => ({
        paths: paths!,
        source,
      })),
      skipped: true,
    }
  }
  assertAdapterPath(repoRoot, 'opencode.json')
  assertAdapterPath(repoRoot, RECEIPT_PATH)
  const receipt = readReceipt(repoRoot)
  const existing: unknown = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, 'utf8'))
    : {}
  if (!isPlainObject(existing)) {
    throw new TypeError(
      `Cannot update OpenCode instructions: ${configPath} must contain an object.`,
    )
  }
  const currentInstructions = existing['instructions']
  if (
    currentInstructions !== undefined &&
    typeof currentInstructions !== 'string' &&
    (!Array.isArray(currentInstructions) ||
      !currentInstructions.every(item => typeof item === 'string'))
  ) {
    throw new TypeError(
      `Cannot update OpenCode instructions: ${configPath} has a malformed instructions field.`,
    )
  }
  const base =
    currentInstructions === undefined
      ? []
      : typeof currentInstructions === 'string'
        ? [currentInstructions]
        : [...currentInstructions]
  for (const entry of receipt.entries) removeOne(base, entry)
  const added = plan.openCodeInstructions.filter(entry => !base.includes(entry))
  const instructions = [...base, ...added]
  const updated = { ...existing, instructions }
  const targetReceipt = path.join(repoRoot, RECEIPT_PATH)
  const receiptContent = `${JSON.stringify({ entries: added, owner: 'vowen-harness-adapters', schemaVersion: 1 }, null, 2)}\n`
  const configContent = `${JSON.stringify(updated, null, 2)}\n`
  if (
    !existsSync(configPath) ||
    readFileSync(configPath, 'utf8') !== configContent
  ) {
    mkdirSync(path.dirname(configPath), { recursive: true })
    writeThroughMirrorLock(configPath, configContent)
  }
  if (
    !existsSync(targetReceipt) ||
    readFileSync(targetReceipt, 'utf8') !== receiptContent
  ) {
    mkdirSync(path.dirname(targetReceipt), { recursive: true })
    writeThroughMirrorLock(targetReceipt, receiptContent)
  }
  return {
    added,
    scopedRules: plan.scopedRules.map(({ paths, source }) => ({
      paths: paths!,
      source,
    })),
    skipped: false,
  }
}

export function findOpenCodeRuleInstructionDrift(repoRoot: string): string[] {
  const plan = planRuleInstructionAdapters(repoRoot)
  const configPath = path.join(repoRoot, 'opencode.json')
  assertAdapterPath(repoRoot, 'opencode.json')
  assertAdapterPath(repoRoot, RECEIPT_PATH)
  const receipt = readReceipt(repoRoot)
  if (!existsSync(configPath)) {
    return plan.openCodeInstructions.length > 0
      ? ['missing OpenCode rule instructions']
      : []
  }
  const config: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
  if (!isPlainObject(config)) return ['malformed OpenCode configuration']
  const actual = config['instructions']
  const values =
    actual === undefined
      ? []
      : typeof actual === 'string'
        ? [actual]
        : Array.isArray(actual) &&
            actual.every(item => typeof item === 'string')
          ? [...actual]
          : undefined
  if (values === undefined) return ['malformed OpenCode instructions']
  const base = [...values]
  for (const entry of receipt.entries) removeOne(base, entry)
  const expected = [
    ...base,
    ...plan.openCodeInstructions.filter(entry => !base.includes(entry)),
  ]
  return JSON.stringify(values) === JSON.stringify(expected)
    ? []
    : ['stale OpenCode rule instructions']
}

export const RULE_ADAPTER_RECEIPT_PATH = RECEIPT_PATH
