export const GH_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--assignee',
  '--base',
  '--body',
  '--body-file',
  '--head',
  '--label',
  '--repo',
  '--title',
  '-a',
  '-B',
  '-b',
  '-F',
  '-H',
  '-l',
  '-R',
  '-t',
])

export const NPM_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--access',
  '--otp',
  '--prefix',
  '--registry',
  '--tag',
  '--workspace',
  '-C',
  '-w',
])

export const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--git-dir',
  '--message',
  '--work-tree',
  '-C',
  '-c',
  '-m',
])

export function positionalArgs(
  argv: readonly string[],
  valueFlags: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
): string[] {
  const words: string[] = []
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) {
      continue
    }
    if (arg === '--') {
      for (let j = i + 1; j < length && words.length < limit; j += 1) {
        const rest = argv[j]
        if (rest !== undefined) {
          words.push(rest)
        }
      }
      break
    }
    if (valueFlags.has(arg)) {
      i += 1
      continue
    }
    if (arg.startsWith('-')) {
      continue
    }
    words.push(arg)
    if (words.length >= limit) {
      break
    }
  }
  return words
}
