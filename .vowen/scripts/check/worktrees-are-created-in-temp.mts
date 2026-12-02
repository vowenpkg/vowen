import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from './shared/paths.mts'

import {
  offsetToLineCol,
  tryParse,
} from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import { parseCommands } from '../../../packages/ai/catalog/hooks/vowen/shared/shell/command.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { nodeText, parseMarkdown, walkMarkdown } from '../lib/markdown-ast.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'

import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const RECIPE = 'pnpm run worktree:create'

export const WORKTREE_RECIPE_FILES: readonly string[] = [
  '.claude/hooks/vowen/primary-checkout-branch-guard/README.md',
  '.claude/skills/vowen/managing-worktrees/SKILL.md',
  'docs/vowen/agents.md/parallel-claude-sessions.md',
]

export interface WorktreeCreationFinding {
  file: string
  line: number
  reason: 'destination' | 'isolation' | 'skill-helper' | 'recipe' | 'syntax'
}

interface CreationNode extends AcornNode {
  arguments?: CreationNode[] | undefined
  elements?: CreationNode[] | undefined
  id?: CreationNode | undefined
  key?: CreationNode | undefined
  value?: unknown | undefined
  name?: string | undefined
}

function creationNodes(root: AcornNode): CreationNode[] {
  const nodes: CreationNode[] = []
  const pending: unknown[] = [root]
  while (pending.length) {
    const value = pending.pop()
    if (!value || typeof value !== 'object' || !('type' in value)) {
      continue
    }
    const node = value as CreationNode
    nodes.push(node)
    const children = Object.values(node)
    for (let i = 0, { length } = children; i < length; i += 1) {
      const child = children[i]
      if (Array.isArray(child)) {
        pending.push(...child)
      } else if (child !== null && typeof child === 'object') {
        pending.push(child)
      }
    }
  }
  return nodes
}

function creationString(node: CreationNode | undefined): string {
  return typeof node?.value === 'string' ? node.value : ''
}

function unsafeWorktreeDestination(args: readonly string[]): boolean {
  const at = args.indexOf('worktree')
  if (at === -1 || args[at + 1] !== 'add') {
    return false
  }
  for (let i = at + 2; i < args.length; i += 1) {
    const arg = args[i]!
    if (['-b', '-B', '--reason'].includes(arg)) {
      i += 1
      continue
    }
    if (arg === '--' || arg.startsWith('-')) {
      continue
    }
    const destination = normalizePath(arg)
    const segments = destination.split('/')
    return (
      segments.includes('..') ||
      segments.some(
        (segment, index) =>
          segment === '.claude' && segments[index + 1] === 'worktrees',
      )
    )
  }
  return false
}

function unsafeWorktreeShell(source: string): boolean {
  if (!source.includes('worktree') || !source.includes('add')) {
    return false
  }
  const shell = source.replace(/<[a-zA-Z][\w-]*>/gu, 'example-task')
  return parseCommands(shell).some(
    command =>
      command.binary === 'git' && unsafeWorktreeDestination(command.args),
  )
}

function unsafeCreationLiteral(node: CreationNode): boolean {
  const value = creationString(node)
  return value.includes('worktree') && unsafeWorktreeShell(value)
}

function creationNodeFault(
  node: CreationNode,
): WorktreeCreationFinding['reason'] | undefined {
  let reason: WorktreeCreationFinding['reason'] | undefined
  if (
    node.type === 'Property' &&
    (node.key?.name ?? creationString(node.key)) === 'isolation' &&
    creationString(node.value as CreationNode | undefined) === 'worktree'
  ) {
    reason = 'isolation'
  } else if (
    node.type === 'ArrayExpression' &&
    unsafeWorktreeDestination((node.elements ?? []).map(creationString))
  ) {
    reason = 'destination'
  } else if (node.type === 'Literal' && unsafeCreationLiteral(node)) {
    reason = 'destination'
  } else if (
    node.type === 'FunctionDeclaration' &&
    node.id?.name === 'resolveSkillWorktreePath' &&
    !creationNodes(node).some(
      child => child.type === 'Identifier' && child.name === 'worktreePathFor',
    )
  ) {
    reason = 'skill-helper'
  }
  return reason
}

function scanCreationSource(
  file: string,
  source: string,
): WorktreeCreationFinding[] {
  const program = tryParse(source)
  if (!program) {
    return [{ file, line: 1, reason: 'syntax' }]
  }
  const findings: WorktreeCreationFinding[] = []
  const nodes = creationNodes(program)
  for (const node of nodes) {
    const reason = creationNodeFault(node)
    if (reason) {
      findings.push({
        file,
        line: offsetToLineCol(source, node.start).line,
        reason,
      })
    }
  }
  return findings
}

function unsafeCreationGuidance(text: string): boolean {
  return text
    .split(/[.!?](?:\s|$)/u)
    .some(
      sentence =>
        /\b(?:allocate|create|ensure|spawn)\b.{0,100}\bworktrees?\b/iu.test(
          sentence,
        ) &&
        (sentence.includes('.claude/worktrees') ||
          sentence.includes('../') ||
          /\b(?:beside|next to|sibling)\b/iu.test(sentence)) &&
        !/\b(?:avoid|do not|don't|forbid|never|reject)\b/iu.test(sentence),
    )
}

function implicitCreationIsolation(source: string): boolean {
  if (!source.includes('isolation') || !source.includes('worktree')) {
    return false
  }
  const program = tryParse(`({${source}})`) ?? tryParse(source)
  return (
    program !== undefined &&
    creationNodes(program).some(
      node =>
        node.type === 'Property' &&
        (node.key?.name ?? creationString(node.key)) === 'isolation' &&
        creationString(node.value as CreationNode | undefined) === 'worktree',
    )
  )
}

function creationSnippetPrefix(source: string, offset = 0): string {
  if (offset <= 0) {
    return ''
  }
  const lastNewline = source.lastIndexOf('\n', offset - 1)
  return source.slice(lastNewline + 1, offset)
}

function scanCreationMarkdown(
  file: string,
  source: string,
): WorktreeCreationFinding[] {
  const findings: WorktreeCreationFinding[] = []
  for (const node of walkMarkdown(parseMarkdown(source))) {
    if (node.type === 'paragraph' && unsafeCreationGuidance(nodeText(node))) {
      findings.push({
        file,
        line: node.position?.start.line ?? 1,
        reason: 'destination',
      })
    }
    if (
      (node.type !== 'code' && node.type !== 'inlineCode') ||
      !node.value.includes('worktree')
    ) {
      continue
    }
    const line = node.position?.start.line ?? 1
    const prefix = creationSnippetPrefix(source, node.position?.start.offset)
    if (/\b(?:avoid|do not|don't|forbid|never|reject)\b/iu.test(prefix)) {
      continue
    }
    if (unsafeWorktreeShell(node.value)) {
      findings.push({ file, line, reason: 'destination' })
    }
    if (implicitCreationIsolation(node.value)) {
      findings.push({ file, line, reason: 'isolation' })
    }
  }
  return findings
}

export function scanWorktreeCreationFile(
  file: string,
  source: string,
): WorktreeCreationFinding[] {
  // oxlint-disable-next-line vowen/no-source-sniffing -- AST prefilter.
  if (!source.includes('worktree')) {
    return []
  }
  const normalized = normalizePath(file)
  if (normalized.endsWith('.md')) {
    return scanCreationMarkdown(file, source)
  }
  if (normalized.endsWith('.sh')) {
    return unsafeWorktreeShell(source)
      ? [{ file, line: 1, reason: 'destination' }]
      : []
  }
  return scanCreationSource(file, source)
}

export function checkWorktreeCreationRecipes(
  sources: ReadonlyMap<string, string>,
): WorktreeCreationFinding[] {
  return WORKTREE_RECIPE_FILES.filter(
    file => !sources.get(file)?.includes(RECIPE),
  ).map(file => ({ __proto__: null, file, line: 1, reason: 'recipe' }))
}

export async function main(): Promise<number> {
  const template = path.join(REPO_ROOT, 'template/base/universal')
  const canonicalRoot = existsSync(template) ? template : REPO_ROOT
  const files = await collectTrackedFiles(
    [
      '.claude/{hooks,skills}/**/*.{md,mts,sh}',
      '.git-hooks/**/*.{mts,sh}',
      'docs/vowen/**/*.md',
      'scripts/**/*.{mts,sh}',
    ],
    {
      cwd: canonicalRoot,
      dot: true,
      includeIgnored: true,
      expectMatches: true,
    },
  )
  const sources = new Map<string, string>()
  const findings: WorktreeCreationFinding[] = []
  for (const file of files) {
    if (
      // Skip test fixtures, generated output, and installed dependencies.
      /(?:^|\/)(?:dist|node_modules|test|tests)(?:\/|$)|\.generated\./u.test(
        normalizePath(file),
      )
    ) {
      continue
    }
    const source = readFileSync(path.join(canonicalRoot, file), 'utf8')
    if (WORKTREE_RECIPE_FILES.includes(file)) {
      sources.set(file, source)
    }
    findings.push(...scanWorktreeCreationFile(file, source))
  }
  if (canonicalRoot !== REPO_ROOT) {
    const repoFiles = await collectTrackedFiles(
      [
        'scripts/repo/**/*.{mts,sh}',
        '.claude/{hooks,skills}/repo/**/*.{md,mts,sh}',
      ],
      { cwd: REPO_ROOT, dot: true },
    )
    for (const file of repoFiles) {
      findings.push(
        ...scanWorktreeCreationFile(
          file,
          readFileSync(path.join(REPO_ROOT, file), 'utf8'),
        ),
      )
    }
  }
  findings.push(...checkWorktreeCreationRecipes(sources))
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const finding = findings[i]!
    logger.error(
      `Worktree creation check failed. Where: ${finding.file}:${finding.line}. Saw: ${finding.reason}; wanted: shared temporary worktree creation. Fix: use ${RECIPE} or worktreePathFor.`,
    )
  }
  return findings.length ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Check that worktree creation uses private temporary directories.',
  help: 'Usage: worktrees-are-created-in-temp [--describe] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
