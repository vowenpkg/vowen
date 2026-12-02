export async function assertHistoryRemoteDestination(
  remote: string,
  runGit: (args: readonly string[]) => Promise<string>,
): Promise<void> {
  const output = await runGit(['config', '--null', '--list', '--includes'])
  if (output && !output.endsWith('\0')) {
    throw new Error('History remote configuration output is incomplete.')
  }
  const entries = output.split('\0')
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const entry = entries[index]!
    const separator = entry.indexOf('\n')
    const key = separator < 0 ? entry : entry.slice(0, separator)
    // Git normalizes section/key names; the middle captures the replacement URL.
    const rewrite = /^url\.(.*)\.(?:insteadof|pushinsteadof)$/u.exec(key)
    if (!rewrite) {
      continue
    }
    if (separator < 0) {
      throw new Error('History remote URL rewrite has no prefix value.')
    }
    const prefix = entry.slice(separator + 1)
    if (
      remote.startsWith(prefix) &&
      `${rewrite[1]}${remote.slice(prefix.length)}` !== remote
    ) {
      throw new Error(
        `History remote URL verification failed. A matching rewrite changes the destination; wanted ${remote}. Fix: remove the matching Git URL rewrite.`,
      )
    }
  }
}
