import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'

import {
  idealSeedEnv,
  modelPickerRows,
  repoSettingsLocalPath,
} from '../../../.claude/hooks/vowen/model-fallback/index.mts'
import { SETTINGS_LOCAL_RELATIVE_PATH } from '../paths.mts'
import { resolveWorktreePath } from '../git/worktree.mts'
import { isGeneratedPath } from '../constants/generated-globs.mts'
import { inspectWorktreeDependencies } from './dependency-safety.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export {
  inspectWorktreeDependencies,
  WORKTREE_DEPENDENCY_INSPECTION_LIMIT,
} from './dependency-safety.mts'

const HYDRATED_KEEL_FILES: ReadonlySet<string> = new Set([
  '.cargo/config.darwin-signing.toml',
  '.cargo/config.toml',
  '.cargo/sign-and-run.sh',
  '.clang-format',
  '.clang-tidy',
  '.config/repo/vitest.config.mts',
  '.config/repo/vitest.settings.mts',
  '.github/copilot-instructions.md',
  '.github/local-ci.Dockerfile',
  '.github/zizmor.yml',
  '.mcp.json',
  'AGENTS.md',
  'CLAUDE.md',
  'clippy.toml',
  'opencode.json',
  'rust-toolchain.toml',
  'rustfmt.toml',
])

const HYDRATED_KEEL_PREFIXES: readonly string[] = [
  '.agents',
  '.claude/agents/vowen',
  '.claude/commands/vowen',
  '.claude/hooks/vowen',
  '.claude/plugins/vowen-statusline',
  '.claude/rules/vowen',
  '.claude/skills/vowen',
  '.claude/workflows',
  '.clinerules',
  '.codex',
  '.config/vowen',
  '.cursor',
  '.github/actions/vowen',
  '.janus',
  '.kiro',
  '.opencode',
  '.windsurf',
  'docs/design/vowen',
  'docs/vowen',
  'docs/references/vowen',
  'patches/vowen',
  'scripts/vowen',
  'test/vowen',
]

function isHydratedKeelPath(filePath: string): boolean {
  const normalized = filePath.replace(/\/+$/u, '')
  if (HYDRATED_KEEL_FILES.has(normalized)) {
    return true
  }
  return HYDRATED_KEEL_PREFIXES.some(
    prefix => normalized === prefix || normalized.startsWith(`${prefix}/`),
  )
}

export interface WorktreeCommandResult {
  code: number
  stderr: string
  stdout: string
}

export type WorktreeCommand = (
  args: readonly string[],
  cwd: string,
  command?: string | undefined,
  input?: string | undefined,
) => Promise<WorktreeCommandResult>

export type WorktreeSafetyReason =
  | 'active'
  | 'dependency-linked'
  | 'recently-edited'
  | 'ignored-content'
  | 'unverified'

export interface WorktreeSafetyConfig {
  allowUnclassifiedIgnoredContent?: boolean | undefined
  allowReviewedDiscard?: boolean | undefined
  candidatePath: string
  deadline: number
  now: number
  pendingUntrackedPaths?: readonly string[] | undefined
  retainedPaths: readonly string[]
  run: WorktreeCommand
  uid?: number | undefined
}

export function containsWorktreePath(parent: string, child: string): boolean {
  return containsResolvedWorktreePath(
    resolveWorktreePath(parent),
    resolveWorktreePath(child),
  )
}

function containsResolvedWorktreePath(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  )
}

export async function inspectWorktreeProcesses(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const uid = config.uid ?? process.getuid?.()
  if (uid === undefined) {
    return 'unverified'
  }
  const result = await config.run(
    ['-nP', '-a', '-u', String(uid), '-F0n'],
    path.dirname(config.candidatePath),
    'lsof',
  )
  if (result.code === 1 && !result.stdout) {
    return undefined
  }
  if (result.code !== 0 || !result.stdout) {
    return 'unverified'
  }
  const fields = result.stdout.split('\0')
  for (let i = 0, { length } = fields; i < length; i += 1) {
    const field = fields[i]!
    const line = field.replace(/^\n/u, '')
    if (
      line.startsWith('n') &&
      containsWorktreePath(
        config.candidatePath,
        resolveWorktreePath(line.slice(1)),
      )
    ) {
      return 'active'
    }
  }
  return undefined
}

export async function inspectWorktreeEdits(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const gitDirectory = await config.run(
    ['rev-parse', '--absolute-git-dir'],
    config.candidatePath,
  )
  const tracked = await config.run(['ls-files', '-z'], config.candidatePath)
  if (
    gitDirectory.code !== 0 ||
    !gitDirectory.stdout.trim() ||
    tracked.code !== 0
  ) {
    return 'unverified'
  }
  const gitPath = gitDirectory.stdout.trim()
  for (const marker of [
    'index.lock',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
  ]) {
    try {
      if ((await fs.lstat(path.join(gitPath, marker))).mode >= 0) {
        return 'active'
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return 'unverified'
      }
    }
  }
  const paths = [
    path.join(gitPath, 'HEAD'),
    path.join(gitPath, 'logs', 'HEAD'),
    ...tracked.stdout
      .split('\0')
      .filter(Boolean)
      .map(file => path.resolve(config.candidatePath, file)),
    ...(config.pendingUntrackedPaths ?? []).map(file =>
      path.resolve(config.candidatePath, file),
    ),
  ]
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const file = paths[i]!
    if (Date.now() >= config.deadline) {
      return 'unverified'
    }
    try {
      // oxlint-disable-next-line keel/prefer-exists-sync -- file metadata
      const stat = await fs.lstat(file)
      if (config.now - stat.mtimeMs <= 5 * 60_000) {
        return 'recently-edited'
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return 'unverified'
      }
    }
  }
  return undefined
}

export async function inspectIgnoredWorktreeContent(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const status = await config.run(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--ignored=matching',
      '--untracked-files=all',
    ],
    config.candidatePath,
  )
  if (status.code !== 0) {
    return 'unverified'
  }
  const entries = status.stdout.split('\0').filter(Boolean)
  let expandIgnored = false
  const pendingUntracked = new Set(config.pendingUntrackedPaths ?? [])
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry.startsWith('?? ')) {
      if (!pendingUntracked.delete(normalizePath(entry.slice(3)))) {
        return 'unverified'
      }
      continue
    }
    if (!entry.startsWith('!! ')) {
      return 'unverified'
    }
    const filename = normalizePath(entry.slice(3))
    if (!isReproducibleWorktreePath(filename)) {
      expandIgnored = true
    }
  }
  if (pendingUntracked.size > 0) {
    return 'unverified'
  }
  if (!expandIgnored) {
    return undefined
  }
  const ignored = await config.run(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
    config.candidatePath,
  )
  if (ignored.code !== 0) {
    return 'unverified'
  }
  const ignoredFiles = ignored.stdout.split('\0').filter(Boolean)
  for (let i = 0, { length } = ignoredFiles; i < length; i += 1) {
    const entry = ignoredFiles[i]!
    const filename = normalizePath(
      entry.startsWith('!! ') ? entry.slice(3) : entry,
    )
    if (
      !config.allowUnclassifiedIgnoredContent &&
      (await isUnclassifiedIgnoredFile(config, filename))
    ) {
      return 'ignored-content'
    }
  }
  return undefined
}

async function isUnclassifiedIgnoredFile(
  config: WorktreeSafetyConfig,
  filename: string,
): Promise<boolean> {
  return (
    !isReproducibleWorktreePath(filename) &&
    !(await hasGeneratedWorktreeSettings(config, filename))
  )
}

async function hasGeneratedWorktreeSettings(
  config: WorktreeSafetyConfig,
  filename: string,
): Promise<boolean> {
  if (
    filename !== SETTINGS_LOCAL_RELATIVE_PATH ||
    Date.now() >= config.deadline
  ) {
    return false
  }
  try {
    const file = repoSettingsLocalPath(config.candidatePath)
    const expected = stringifyWithFormatting(
      { modelPicker: { options: modelPickerRows() }, env: idealSeedEnv() },
      getDefaultFormatting(),
    )
    const stat = await fs.lstat(file)
    return (
      stat.isFile() &&
      stat.size === Buffer.byteLength(expected) &&
      (await fs.readFile(file, 'utf8')) === expected
    )
  } catch {
    return false
  }
}

function isReproducibleWorktreePath(filename: string): boolean {
  const segments = filename.split('/')
  return (
    segments.includes('node_modules') ||
    segments.includes('.cache') ||
    isHydratedKeelPath(filename) ||
    isGeneratedPath(filename)
  )
}

interface WorktreeSubmoduleDeclaration {
  name: string
  relative: string
}

function parseWorktreeSubmoduleDeclarations(
  stdout: string,
): WorktreeSubmoduleDeclaration[] | undefined {
  const parsed: WorktreeSubmoduleDeclaration[] = []
  const declarations = stdout.split('\0').filter(Boolean)
  for (let i = 0, { length } = declarations; i < length; i += 1) {
    const declaration = declarations[i]!
    const separator = declaration.indexOf('\n')
    const key = declaration.slice(0, separator)
    const relative = declaration.slice(separator + 1)
    if (
      separator < 1 ||
      !key.startsWith('submodule.') ||
      !key.endsWith('.path') ||
      !relative
    ) {
      return undefined
    }
    const name = key.slice('submodule.'.length, -'.path'.length)
    if (!name) {
      return undefined
    }
    parsed.push({ name, relative })
  }
  return parsed
}

async function inspectDeclaredWorktreeSubmodule(
  config: WorktreeSafetyConfig,
  declaration: WorktreeSubmoduleDeclaration,
): Promise<WorktreeSafetyReason | undefined> {
  const submodulePath = path.resolve(config.candidatePath, declaration.relative)
  if (!containsWorktreePath(config.candidatePath, submodulePath)) {
    return 'unverified'
  }
  try {
    // oxlint-disable-next-line keel/prefer-exists-sync -- marker type
    const marker = await fs.lstat(path.join(submodulePath, '.git'))
    if (!marker.isDirectory() && !marker.isFile()) {
      return 'unverified'
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    return 'unverified'
  }
  const configured = await config.run(
    [
      'config',
      '--file',
      '.gitmodules',
      '--get',
      `submodule.${declaration.name}.ref`,
    ],
    config.candidatePath,
  )
  if (configured.code !== 0 || !configured.stdout.trim()) {
    return 'unverified'
  }
  const head = await config.run(
    ['rev-parse', '--verify', 'HEAD'],
    submodulePath,
  )
  const pinned = await config.run(
    ['rev-parse', '--verify', `${configured.stdout.trim()}^{commit}`],
    submodulePath,
  )
  const status = await config.run(
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=none',
    ],
    submodulePath,
  )
  if (
    head.code !== 0 ||
    pinned.code !== 0 ||
    status.code !== 0 ||
    head.stdout.trim() !== pinned.stdout.trim()
  ) {
    return 'unverified'
  }
  return status.stdout ? 'ignored-content' : undefined
}

export async function inspectWorktreeSubmodules(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const listed = await config.run(
    [
      'config',
      '--file',
      '.gitmodules',
      '--null',
      '--get-regexp',
      '^submodule\\..*\\.path$',
    ],
    config.candidatePath,
  )
  if (listed.code === 1 && !listed.stdout) {
    return undefined
  }
  if (listed.code !== 0) {
    return 'unverified'
  }
  const declarations = parseWorktreeSubmoduleDeclarations(listed.stdout)
  if (!declarations) {
    return 'unverified'
  }
  for (let i = 0, { length } = declarations; i < length; i += 1) {
    if (Date.now() >= config.deadline) {
      return 'unverified'
    }
    const keep = await inspectDeclaredWorktreeSubmodule(
      config,
      declarations[i]!,
    )
    if (keep) {
      return keep
    }
  }
  return undefined
}

export async function inspectWorktreeSafety(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const checks = [
    ...(config.allowReviewedDiscard
      ? []
      : [() => inspectIgnoredWorktreeContent(config)]),
    () => inspectWorktreeProcesses(config),
    () => inspectWorktreeDependencies(config),
    ...(config.allowReviewedDiscard
      ? []
      : [() => inspectWorktreeSubmodules(config)]),
  ]
  for (let i = 0, { length } = checks; i < length; i += 1) {
    const reason = await checks[i]!()
    if (reason) {
      return reason
    }
  }
  return undefined
}

export async function inspectWorktreeLandingSafety(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  return (
    (await inspectWorktreeSubmodules(config)) ??
    (await inspectWorktreeProcesses(config))
  )
}
