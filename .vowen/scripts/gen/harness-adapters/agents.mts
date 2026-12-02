import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseDocument, stringify } from 'yaml'

import { modelForRoute, routeForAgent } from '../../ai/agent-offload.mts'
import { equivalentModel } from '../../ai/model/choices.mts'
import { CODEX_MODELS } from '../../ai/codex-model.mts'
import { PROVIDER_OPENAI } from '../../spend/offload.mts'
import { strictDeleteSync } from '../../fs/strict.mts'
import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import {
  assertAdapterPath,
  planRuleInstructionAdapters,
  relocatePromptLinks,
  renderCodexRuleInstructions,
  RULE_ADAPTER_RECEIPT_PATH,
} from './instructions.mts'

const SOURCE_DIR = '.claude/agents/vowen'
const RECEIPT_PATH = '.codex/.vowen-agent-adapters.generated.json'
const REVIEW_ROLES = [
  'code-reviewer',
  'pr-review',
  'security-reviewer',
] as const
const FRONTMATTER_FIELDS = new Set([
  'name',
  'description',
  'effort',
  'model',
  'route',
  'tools',
])
const CODEX_REVIEWER_LIMITATION =
  'Codex custom agents inherit the parent MCP configuration and cannot override it. No active definition is emitted until a launcher proves inherited MCP tools are read-only or absent.'

interface CanonicalAgent {
  body: string
  description: string
  model: string | undefined
  name: string
  route: string | undefined
}

export interface AgentAdapterOutput {
  content: string
  dest: string
  name: string
  target: 'codex' | 'opencode'
}

export interface AgentAdapterUnavailable {
  name: string
  reason: string
  target: 'codex' | 'opencode'
}

export interface AgentAdapterPlan {
  candidates: readonly AgentAdapterOutput[]
  outputs: readonly AgentAdapterOutput[]
  unavailable: readonly AgentAdapterUnavailable[]
}

interface AgentAdapterReceipt {
  files: Record<string, string>
  schemaVersion: 1
}

export interface AgentAdapterWriteReport extends AgentAdapterPlan {
  written: readonly string[]
}

function sourcePath(name: string): string {
  return path.posix.join(SOURCE_DIR, `${name}.md`)
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function validateCanonicalAgentMetadata(
  name: string,
  record: Record<string, unknown>,
): void {
  for (const key of Object.keys(record)) {
    if (!FRONTMATTER_FIELDS.has(key)) {
      throw new TypeError(
        `Agent ${name} has unsupported frontmatter field: ${key}.`,
      )
    }
  }
  if (
    record['name'] !== name ||
    typeof record['description'] !== 'string' ||
    !isOptionalString(record['effort']) ||
    !isOptionalString(record['model']) ||
    !isOptionalString(record['route']) ||
    !isOptionalString(record['tools'])
  ) {
    throw new TypeError(
      `Agent ${name} frontmatter does not match the vowen schema.`,
    )
  }
  const route = routeForAgent(name)
  const routeReference = `.vowen/scripts/ai/agent-offload.mts#${name}`
  if (
    record['route'] !== undefined &&
    (route === undefined || record['route'] !== routeReference)
  ) {
    throw new TypeError(
      `Agent ${name} declares a stale model-routing reference.`,
    )
  }
}

function parseCanonicalAgent(name: string, source: string): CanonicalAgent {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  if (lines[0] !== '---') {
    throw new TypeError(`Agent ${name} has no YAML frontmatter.`)
  }
  const end = lines.indexOf('---', 1)
  if (end < 0) {
    throw new TypeError(`Agent ${name} has unclosed YAML frontmatter.`)
  }
  const document = parseDocument(lines.slice(1, end).join('\n'), {
    uniqueKeys: true,
  })
  if (document.errors.length > 0) {
    throw new TypeError(`Agent ${name} has invalid YAML frontmatter.`)
  }
  const metadata: unknown = document.toJS()
  if (
    typeof metadata !== 'object' ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    throw new TypeError(`Agent ${name} frontmatter must be an object.`)
  }
  const record = metadata as Record<string, unknown>
  validateCanonicalAgentMetadata(name, record)
  return {
    body: lines
      .slice(end + 1)
      .join('\n')
      .trimStart(),
    description: record['description'] as string,
    model: record['model'] as string | undefined,
    name,
    route: record['route'] as string | undefined,
  }
}

function claudeFamily(model: string | undefined): string | undefined {
  if (model === undefined) {
    return undefined
  }
  return /(?:^|[-/])(fable|opus|sonnet|haiku)(?:[-/]|$)/iu.exec(model)?.[1]
}

function codexModel(agent: CanonicalAgent): string | undefined {
  if (
    agent.model &&
    CODEX_MODELS.includes(agent.model as (typeof CODEX_MODELS)[number])
  ) {
    return agent.model
  }
  const family = claudeFamily(agent.model)
  return family
    ? equivalentModel(family.toLowerCase(), PROVIDER_OPENAI)
    : undefined
}

function openCodeModel(agent: CanonicalAgent): string | undefined {
  const route = routeForAgent(agent.name)
  if (route?.backend !== 'opencode') {
    return undefined
  }
  if (
    agent.model?.startsWith('fireworks-ai/') ||
    agent.model?.startsWith('synthetic/')
  ) {
    return agent.model
  }
  return modelForRoute(route)
}

function renderCodexAgent(
  agent: CanonicalAgent,
  model: string,
  rulePrompt: string,
): AgentAdapterOutput {
  const dest = `.codex/agents/vowen-${agent.name}.toml`
  const prompt = relocatePromptLinks(agent.body, sourcePath(agent.name), dest)
  const instructions = rulePrompt ? `${rulePrompt}\n\n${prompt}` : prompt
  const content = [
    `# Generated from ${sourcePath(agent.name)}. Regenerate with .vowen/scripts/gen/harness-adapters.mts.`,
    `# Model mapping: ${agent.model} -> ${model} via the existing vowen routing model.`,
    `name = ${JSON.stringify(`vowen-${agent.name}`)}`,
    `description = ${JSON.stringify(agent.description)}`,
    `developer_instructions = ${JSON.stringify(instructions)}`,
    `model = ${JSON.stringify(model)}`,
    '',
    '[features]',
    'shell_tool = false',
    'apps = false',
    'plugins = false',
    'memories = false',
    'request_permissions_tool = false',
    '',
    '[skills]',
    'include_instructions = false',
    '',
    '[skills.bundled]',
    'enabled = false',
    '',
  ].join('\n')
  return { content, dest, name: `vowen-${agent.name}`, target: 'codex' }
}

function renderOpenCodeAgent(
  agent: CanonicalAgent,
  model: string,
): AgentAdapterOutput {
  const name = `vowen-${agent.name}`
  const dest = `.opencode/agents/${name}.md`
  const prompt = relocatePromptLinks(agent.body, sourcePath(agent.name), dest)
  const frontmatter = stringify(
    {
      description: agent.description,
      mode: 'subagent',
      model,
      name,
      permission: {
        '*': 'deny',
        bash: 'deny',
        edit: 'deny',
        glob: 'allow',
        grep: 'allow',
        list: 'allow',
        lsp: 'deny',
        'mcp_*': 'deny',
        read: 'allow',
        task: 'deny',
        webfetch: 'deny',
        write: 'deny',
      },
    },
    { lineWidth: 0 },
  ).trimEnd()
  return {
    content: `---\n${frontmatter}\n---\n\n${prompt.trimEnd()}\n`,
    dest,
    name,
    target: 'opencode',
  }
}

export function planAgentAdapters(
  repoRoot: string,
  options?: { sourceNames?: readonly string[] | undefined } | undefined,
): AgentAdapterPlan {
  const names = options?.sourceNames ?? REVIEW_ROLES
  const outputs: AgentAdapterOutput[] = []
  const candidates: AgentAdapterOutput[] = []
  const unavailable: AgentAdapterUnavailable[] = []
  const rules = planRuleInstructionAdapters(repoRoot)
  const scopedRuleNote =
    rules.scopedRules.length > 0
      ? [
          '## Claude scoped rules require task-specific loading',
          '',
          'The source-file matching conditions from these Claude rules do not load automatically here. Inspect the task files and read a listed rule when its paths match:',
          ...rules.scopedRules.map(
            rule => `- ${rule.source}: ${rule.paths!.join(', ')}`,
          ),
        ].join('\n')
      : ''
  for (const name of names) {
    const source = sourcePath(name)
    const agent = parseCanonicalAgent(
      name,
      readFileSync(path.join(repoRoot, source), 'utf8'),
    )
    const route = routeForAgent(name)
    const mapping = codexModel(agent)
    if (route?.backend === 'codex' && mapping) {
      const dest = `.codex/agents/vowen-${agent.name}.toml`
      const rulePrompt = [
        renderCodexRuleInstructions(rules, dest),
        scopedRuleNote,
      ]
        .filter(Boolean)
        .join('\n\n')
      candidates.push(renderCodexAgent(agent, mapping, rulePrompt))
      unavailable.push({
        name,
        reason: CODEX_REVIEWER_LIMITATION,
        target: 'codex',
      })
    } else if (route?.backend === 'codex') {
      unavailable.push({
        name,
        reason: `No explicit Codex model mapping exists for canonical model ${String(agent.model)}.`,
        target: 'codex',
      })
    } else {
      unavailable.push({
        name,
        reason:
          'The vowen model-routing table does not assign this role to Codex.',
        target: 'codex',
      })
    }
    const model = openCodeModel(agent)
    if (model) {
      const output = renderOpenCodeAgent(agent, model)
      outputs.push({
        ...output,
        content: scopedRuleNote
          ? output.content.replace(/\n\s*$/, `\n\n${scopedRuleNote}\n`)
          : output.content,
      })
    } else {
      unavailable.push({
        name,
        reason:
          'The vowen model-routing table does not assign this role to OpenCode.',
        target: 'opencode',
      })
    }
  }
  return { candidates, outputs, unavailable }
}

function digest(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function readReceipt(repoRoot: string): AgentAdapterReceipt {
  assertAdapterPath(repoRoot, RECEIPT_PATH)
  const receipt = path.join(repoRoot, RECEIPT_PATH)
  if (!existsSync(receipt)) {
    return { files: {}, schemaVersion: 1 }
  }
  if (!lstatSync(receipt).isFile()) {
    throw new TypeError(
      `Agent adapter receipt is not a regular file: ${receipt}.`,
    )
  }
  const parsed: unknown = JSON.parse(readFileSync(receipt, 'utf8'))
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>)['schemaVersion'] !== 1 ||
    typeof (parsed as Record<string, unknown>)['files'] !== 'object' ||
    (parsed as Record<string, unknown>)['files'] === null ||
    Array.isArray((parsed as Record<string, unknown>)['files'])
  ) {
    throw new TypeError(`Agent adapter receipt is invalid: ${receipt}.`)
  }
  return parsed as AgentAdapterReceipt
}

function validateReceiptPath(relative: string, expected: Set<string>): void {
  if (!expected.has(relative)) {
    throw new TypeError(
      `Agent adapter receipt contains an unknown path: ${relative}.`,
    )
  }
}

function verifyAgentAdapterTargets(
  repoRoot: string,
  receipt: AgentAdapterReceipt,
  current: ReadonlyMap<string, string>,
  preserved: ReadonlySet<string>,
): void {
  const allowed = new Set([
    ...REVIEW_ROLES.map(name => `.codex/agents/vowen-${name}.toml`),
    ...REVIEW_ROLES.map(name => `.opencode/agents/vowen-${name}.md`),
  ])
  const possible = new Set([...Object.keys(receipt.files), ...current.keys()])
  for (const relative of possible) {
    validateReceiptPath(relative, allowed)
    if (preserved.has(relative)) {
      continue
    }
    assertAdapterPath(repoRoot, relative)
    const target = path.join(repoRoot, relative)
    const generatedHash = receipt.files[relative]
    if (!existsSync(target)) {
      continue
    }
    if (!lstatSync(target).isFile()) {
      throw new TypeError(
        `Agent adapter destination is not a regular file: ${target}.`,
      )
    }
    const currentHash = digest(readFileSync(target, 'utf8'))
    if (generatedHash === undefined || currentHash !== generatedHash) {
      throw new TypeError(
        `Agent adapter collision. Where: ${target}. Saw: host-owned or modified content; wanted an unchanged vowen-generated file. Fix: rename the host file or repair the generation receipt.`,
      )
    }
  }
}

function pruneStaleAgentAdapters(
  repoRoot: string,
  receipt: AgentAdapterReceipt,
  current: ReadonlyMap<string, string>,
  preserved: ReadonlySet<string>,
): Record<string, string> {
  const nextFiles: Record<string, string> = {}
  for (const relative of Object.keys(receipt.files)) {
    if (current.has(relative)) {
      continue
    }
    if (preserved.has(relative)) {
      nextFiles[relative] = receipt.files[relative]!
      continue
    }
    assertAdapterPath(repoRoot, relative)
    const target = path.join(repoRoot, relative)
    if (existsSync(target)) {
      strictDeleteSync(target, { base: repoRoot })
    }
  }
  return nextFiles
}

export function writeAgentAdapters(
  repoRoot: string,
  options?: { preservedPaths?: ReadonlySet<string> | undefined } | undefined,
): AgentAdapterWriteReport {
  const plan = planAgentAdapters(repoRoot)
  const receiptPath = path.join(repoRoot, RECEIPT_PATH)
  if (options?.preservedPaths?.has(RECEIPT_PATH)) {
    return { ...plan, written: [] }
  }
  const receipt = readReceipt(repoRoot)
  const current = new Map(
    plan.outputs.map(output => [output.dest, output.content]),
  )
  const preserved = options?.preservedPaths ?? new Set<string>()
  verifyAgentAdapterTargets(repoRoot, receipt, current, preserved)
  const nextFiles = pruneStaleAgentAdapters(
    repoRoot,
    receipt,
    current,
    preserved,
  )
  const written: string[] = []
  for (const output of plan.outputs) {
    if (preserved.has(output.dest)) {
      if (receipt.files[output.dest]) {
        nextFiles[output.dest] = receipt.files[output.dest]!
      }
      continue
    }
    assertAdapterPath(repoRoot, output.dest)
    const target = path.join(repoRoot, output.dest)
    const hash = digest(output.content)
    if (
      !existsSync(target) ||
      readFileSync(target, 'utf8') !== output.content
    ) {
      mkdirSync(path.dirname(target), { recursive: true })
      writeThroughMirrorLock(target, output.content)
      written.push(output.dest)
    }
    nextFiles[output.dest] = hash
  }
  const receiptContent = `${JSON.stringify({ files: nextFiles, schemaVersion: 1 }, null, 2)}\n`
  if (
    !existsSync(receiptPath) ||
    readFileSync(receiptPath, 'utf8') !== receiptContent
  ) {
    mkdirSync(path.dirname(receiptPath), { recursive: true })
    writeThroughMirrorLock(receiptPath, receiptContent)
  }
  return { ...plan, written }
}

export function findAgentAdapterDrift(repoRoot: string): string[] {
  const plan = planAgentAdapters(repoRoot)
  const receipt = readReceipt(repoRoot)
  const drift: string[] = []
  const currentPaths = new Set(plan.outputs.map(output => output.dest))
  for (const output of plan.outputs) {
    assertAdapterPath(repoRoot, output.dest)
    const target = path.join(repoRoot, output.dest)
    if (!existsSync(target)) {
      drift.push(`missing agent adapter: ${output.dest}`)
      continue
    }
    if (!lstatSync(target).isFile()) {
      drift.push(`non-regular agent adapter: ${output.dest}`)
      continue
    }
    const content = readFileSync(target, 'utf8')
    if (
      content !== output.content ||
      receipt.files[output.dest] !== digest(content)
    ) {
      drift.push(`stale agent adapter: ${output.dest}`)
    }
  }
  for (const relative of Object.keys(receipt.files)) {
    if (!currentPaths.has(relative)) {
      drift.push(`obsolete generated agent adapter: ${relative}`)
    }
  }
  return drift
}

export const AGENT_ADAPTER_PATHS = [
  RECEIPT_PATH,
  RULE_ADAPTER_RECEIPT_PATH,
  ...REVIEW_ROLES.map(name => `.codex/agents/vowen-${name}.toml`),
  ...REVIEW_ROLES.map(name => `.opencode/agents/vowen-${name}.md`),
] as const
