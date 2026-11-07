import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

const SOURCE_EXTENSIONS = new Set([
  '.c',
  '.cc',
  '.cpp',
  '.cs',
  '.go',
  '.h',
  '.hpp',
  '.html',
  '.java',
  '.js',
  '.json',
  '.jsonc',
  '.jsx',
  '.md',
  '.mjs',
  '.mts',
  '.proto',
  '.py',
  '.rs',
  '.sh',
  '.sql',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
])

export type ReviewSnapshotEntry = {
  readonly objectId: string
  readonly path: string
}

export function reviewSnapshotEntries(
  records: ReadonlyArray<string>,
): ReviewSnapshotEntry[] {
  const entries: ReviewSnapshotEntry[] = []
  for (let index = 0, { length } = records; index < length; index += 1) {
    const record = records[index]!
    const separator = record.indexOf('\t')
    if (separator < 0) {
      continue
    }
    const metadata = record.slice(0, separator).split(' ')
    const mode = metadata[0]
    const type = metadata[1]
    const file = normalizePath(record.slice(separator + 1))
    if (
      type !== 'blob' ||
      (mode !== '100644' && mode !== '100755') ||
      file
        .split('/')
        .some(segment =>
          ['.agents', '.claude', '.codex', '.git', '.opencode'].includes(
            segment,
          ),
        ) ||
      ['AGENTS.MD', 'CLAUDE.MD'].includes(path.basename(file).toUpperCase()) ||
      file.startsWith('/') ||
      file.split('/').some(segment => segment === '.' || segment === '..') ||
      (!SOURCE_EXTENSIONS.has(path.extname(file).toLowerCase()) &&
        !['.gitignore', 'Dockerfile', 'Makefile'].includes(path.basename(file)))
    ) {
      continue
    }
    const objectId = metadata[2]
    if (!objectId || !/^[a-f0-9]{40,64}$/u.test(objectId)) {
      continue
    }
    entries.push({ objectId, path: file })
  }
  return entries
}
