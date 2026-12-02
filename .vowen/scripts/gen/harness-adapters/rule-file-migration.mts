// oxlint-disable-next-line vowen/prefer-spawn-over-execsync -- synchronous authority repair runs inside the dependency-free bootstrap.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { POINTER_BODY } from './catalog.mts'

export const LEGACY_RULE_FILE = 'CLAUDE.md'
export const RULE_FILE = 'AGENTS.md'

function ruleStat(file: string) {
  return lstatSync(file, { throwIfNoEntry: false })
}

function isRulePointer(body: string): boolean {
  const oldBody = POINTER_BODY.slice('# Engineering rules\n\n'.length)
  return [POINTER_BODY, oldBody].some(
    pointer =>
      body.trim() === pointer.trim() ||
      body.trim() === (pointer + '\n@AGENTS.md\n').trim(),
  )
}

export function isGeneratedRuleBody(body: string): boolean {
  const normalized = body.replaceAll('\r\n', '\n')
  if (isRulePointer(normalized)) {
    return true
  }
  const oldBody = POINTER_BODY.slice('# Engineering rules\n\n'.length)
  if (
    ![POINTER_BODY, oldBody].some(pointer =>
      normalized.trimStart().startsWith(pointer.trimEnd()),
    )
  ) {
    return false
  }
  const lines = normalized.split(/\r?\n/)
  const markers = lines.filter(line =>
    // A vowen-like HTML marker also counts when its tag or close is malformed.
    /^\s*<!--\s*(?:(?:BEGIN|END)\s+)?<?\/?\s*vowen\b/i.test(line),
  )
  const starts = lines.flatMap((line, index) => {
    const match =
      // Match the complete emitted opening line and its optional BEGIN form.
      /^\s*<!--\s*(?:BEGIN\s+)?<(vowen(?:-canonical)?)>\s*-->\s*$/i.exec(line)
    return match ? [[index, match[1]!.toLowerCase()] as const] : []
  })
  const ends = lines.flatMap((line, index) => {
    const match =
      // Capture the closing tag to require the same tag on both boundaries.
      /^\s*<!--\s*(?:END\s+)?<\/(vowen(?:-canonical)?)>\s*-->\s*$/i.exec(line)
    return match ? [[index, match[1]!.toLowerCase()] as const] : []
  })
  if (markers.length === 0) {
    return false
  }
  if (
    markers.length !== 2 ||
    starts.length !== 1 ||
    ends.length !== 1 ||
    starts[0]![0] >= ends[0]![0] ||
    starts[0]![1] !== ends[0]![1]
  ) {
    throw new Error(
      'Cannot classify engineering rules. Where: generated rule pointer. Saw: ambiguous vowen markers; wanted: one complete vowen block. Fix: restore authored AGENTS.md before continuing.',
    )
  }
  return isRulePointer(
    [...lines.slice(0, starts[0]![0]), ...lines.slice(ends[0]![0] + 1)].join(
      '\n',
    ),
  )
}

function committedRuleBody(dest: string, revision: string): string | undefined {
  const entry = execFileSync(
    'git',
    ['ls-tree', revision, '--', LEGACY_RULE_FILE],
    { cwd: dest, encoding: 'utf8' },
  )
  // Require a regular Git blob and the exact legacy root filename.
  const match = /^(100644|100755) blob ([a-f0-9]+)\tCLAUDE\.md\n$/.exec(entry)
  if (!match) {
    return undefined
  }
  const body = execFileSync('git', ['cat-file', 'blob', match[2]!], {
    cwd: dest,
    encoding: 'utf8',
  })
  return body
}

function recoverRuleAuthority(dest: string): string {
  if (committedRuleBody(dest, 'HEAD') === undefined) {
    throw new Error(
      `Cannot recover engineering rules in ${dest}: HEAD:CLAUDE.md is not a regular tracked file. Restore authored AGENTS.md before continuing.`,
    )
  }
  const revisions = execFileSync(
    'git',
    ['rev-list', '--first-parent', '--max-count=32', 'HEAD'],
    { cwd: dest, encoding: 'utf8' },
  )
    .trim()
    .split(/\r?\n/)
  for (let i = 0, { length } = revisions; i < length; i += 1) {
    const revision = revisions[i]!
    const body = committedRuleBody(dest, revision)
    if (body?.trim() && !isGeneratedRuleBody(body)) {
      return body
    }
  }
  throw new Error(
    `Cannot recover engineering rules in ${dest}: the latest 32 first-parent commits contain no authored CLAUDE.md. Restore authored AGENTS.md before continuing.`,
  )
}

export function migrateRuleFile(
  dest: string,
  options?: { preservedPaths?: ReadonlySet<string> | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const { preservedPaths } = opts
  if (preservedPaths?.has(LEGACY_RULE_FILE) || preservedPaths?.has(RULE_FILE)) {
    return false
  }
  return migrateUnpreservedRuleFile(dest)
}

function migrateUnpreservedRuleFile(dest: string): boolean {
  const legacy = path.join(dest, LEGACY_RULE_FILE)
  const current = path.join(dest, RULE_FILE)
  const currentStat = ruleStat(current)
  if (currentStat?.isSymbolicLink()) {
    const target = readlinkSync(current)
    if (target !== LEGACY_RULE_FILE && target !== './' + LEGACY_RULE_FILE) {
      throw new Error(
        `Cannot migrate engineering rules at ${current}: unexpected symlink target. Restore a regular AGENTS.md before continuing.`,
      )
    }
  } else if (currentStat) {
    if (!currentStat.isFile()) {
      throw new Error(
        `Cannot migrate engineering rules at ${current}: expected a regular file. Restore authored AGENTS.md before continuing.`,
      )
    }
    if (!isGeneratedRuleBody(readFileSync(current, 'utf8'))) {
      return false
    }
  }
  const legacyStat = ruleStat(legacy)
  if (!legacyStat && !currentStat) {
    return false
  }
  if (!legacyStat?.isFile()) {
    throw new Error(
      `Cannot migrate engineering rules at ${legacy}: expected a regular authored file. Restore authored AGENTS.md before continuing.`,
    )
  }
  const body = readFileSync(legacy, 'utf8')
  if (!isGeneratedRuleBody(body)) {
    if (!body.trim()) {
      throw new Error(
        `Cannot migrate engineering rules at ${legacy}: the file is empty. Restore authored AGENTS.md before continuing.`,
      )
    }
    renameSync(legacy, current)
    return true
  }
  const recovered = recoverRuleAuthority(dest)
  const temporary = current + '.' + crypto.randomUUID() + '.tmp'
  writeFileSync(temporary, recovered, { flag: 'wx' })
  try {
    renameSync(temporary, current)
  } finally {
    if (ruleStat(temporary)) {
      // This private regular temp file needs no recursive safe-delete behavior.
      // oxlint-disable-next-line vowen/prefer-safe-delete -- private temp file
      unlinkSync(temporary)
    }
  }
  return true
}
