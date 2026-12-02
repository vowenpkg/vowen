// Coverage directives are comments, so parser positions can remove them without changing code.
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  assertSourceSnapshot,
  utilitySources,
} from '../quality/source-snapshot.mts'

export function neutralizeCoverageDirectives(source, filename, parseSync) {
  const parsed = parseSync(filename, source, {
    lang: filename.endsWith('.mts') || filename.endsWith('.ts') ? 'ts' : 'js',
  })
  if (parsed.errors.length) {
    throw new Error('Cannot parse strict coverage source: ' + filename)
  }
  const directives = parsed.comments.filter(comment => {
    const normalized = comment.value
      .split('')
      .map(character => (character.trim() === '' ? ' ' : character))
      .join('')
      .split(' ')
      .filter(Boolean)
      .join(' ')
    return ['istanbul', 'v8', 'c8', 'node:coverage'].some(prefix =>
      normalized.includes(prefix + ' ignore '),
    )
  })
  let output = source
  for (const comment of directives.toSorted((a, b) => b.start - a.start)) {
    const whitespace = source
      .slice(comment.start, comment.end)
      .split('')
      .map(character =>
        character === '\r' || character === '\n' ? character : ' ',
      )
      .join('')
    output =
      output.slice(0, comment.start) + whitespace + output.slice(comment.end)
  }
  // The provider scans raw lines for start/stop, even inside literals. Such a
  // value cannot be erased without changing observable behavior, so reject it.
  const rawLineHint =
    /(?:istanbul|[cv]8|node:coverage)\s+ignore\s+(?:start|stop)(?=\W|$)/
  if (output.split('\n').some(line => rawLineHint.test(line))) {
    throw new Error(
      'Unsupported coverage start/stop text remains outside comments: ' +
        filename,
    )
  }
  return {
    source: output,
    directives: directives.map(({ start, end, value }) => ({
      start,
      end,
      directive: value.trim(),
    })),
  }
}

export async function createStrictCoverageMirror(
  root,
  destination,
  runtime,
  directories = ['packages/pasta/src', 'test/pasta/contracts'],
  sourceVersions,
) {
  if (!runtime) {
    throw new Error('Strict coverage requires VOWEN_ROLLDOWN_MODULE')
  }
  const { parseSync } = await import(
    new URL('./utils-index.mjs', pathToFileURL(runtime))
  )
  const neutralized = []
  for (const directory of directories) {
    cpSync(path.join(root, directory), path.join(destination, directory), {
      recursive: true,
    })
  }
  if (sourceVersions) {
    // Validate the copied bytes before removing any comments. A source that changed
    // during copying must not be measured under an earlier source fingerprint.
    assertSourceSnapshot(
      destination,
      sourceVersions,
      utilitySources(destination),
    )
  }
  for (const directory of directories) {
    const stack = [directory]
    while (stack.length) {
      const current = stack.pop()
      for (const entry of readdirSync(path.join(destination, current), {
        withFileTypes: true,
      })) {
        const relative = path.join(current, entry.name)
        if (entry.isDirectory()) {
          stack.push(relative)
          continue
        }
        if (
          !['.mjs', '.cjs', '.mts', '.js', '.ts'].includes(
            path.extname(entry.name),
          )
        ) {
          continue
        }
        const file = path.join(destination, relative)
        const transformed = neutralizeCoverageDirectives(
          readFileSync(file, 'utf8'),
          relative,
          parseSync,
        )
        if (transformed.directives.length) {
          writeFileSync(file, transformed.source)
          neutralized.push({
            file: relative,
            directives: transformed.directives,
          })
        }
      }
    }
  }
  return neutralized
}

export function restoreCoveragePaths(report, mirror, root) {
  const restored = {}
  for (const [filename, entry] of Object.entries(report)) {
    const target = filename.startsWith(mirror + path.sep)
      ? root + filename.slice(mirror.length)
      : filename
    restored[target] = entry
    if (
      entry &&
      typeof entry === 'object' &&
      entry.path?.startsWith(mirror + path.sep)
    ) {
      entry.path = root + entry.path.slice(mirror.length)
    }
  }
  return restored
}
