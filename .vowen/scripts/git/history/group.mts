export interface HistoryChange {
  readonly sha: string
  readonly parents: readonly string[]
  readonly tree: string
  readonly author: string
  readonly message: string
  readonly files: readonly string[]
}

export interface HistoryGroup {
  readonly commits: readonly HistoryChange[]
  readonly message: string
  readonly tree: string
}

function historyConcern(commit: HistoryChange): string | undefined {
  if (commit.parents.length !== 1 || commit.files.length === 0) {
    return undefined
  }
  // Split both LF and CRLF commit messages before checking the subject.
  const subject = commit.message.split(/\r?\n/, 1)[0] ?? ''
  // A scoped Conventional Commit identifies a concern; breaking markers never combine.
  const match = /^([a-z]+)\(([^)\r\n]+)\): (.+)$/u.exec(subject)
  if (!match || /^BREAKING[ -]CHANGE:/mu.test(commit.message)) {
    return undefined
  }
  // Version reservation and release markers retain their own commit boundaries.
  if (
    /^(?:release|version)$/iu.test(match[2]!) ||
    /\bbump version\b/iu.test(subject)
  ) {
    return undefined
  }
  return `${match[1]}(${match[2]})`
}

function historyFilesOverlap(
  left: readonly HistoryChange[],
  right: HistoryChange,
): boolean {
  const paths = new Set(left.flatMap(commit => commit.files))
  return right.files.some(file => paths.has(file))
}

export function groupHistoryChanges(
  commits: readonly HistoryChange[],
): HistoryGroup[] {
  const groups: HistoryChange[][] = []
  for (const commit of commits) {
    const group = groups.at(-1)
    const previous = group?.at(-1)
    const concern = historyConcern(commit)
    if (
      group &&
      previous &&
      concern &&
      historyConcern(previous) === concern &&
      commit.author === previous.author &&
      commit.parents[0] === previous.sha &&
      historyFilesOverlap(group, commit)
    ) {
      group.push(commit)
    } else {
      groups.push([commit])
    }
  }
  return groups.map(group => ({
    __proto__: null,
    commits: group,
    message:
      group.length === 1
        ? group[0]!.message
        : // Keep the grouped subject free of CRLF carriage returns.
          `${group[0]!.message.split(/\r?\n/, 1)[0]}\n\n${group.map(commit => commit.message.trim()).join('\n\n')}`,
    tree: group.at(-1)!.tree,
  }))
}
