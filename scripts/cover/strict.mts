// Coverage directives are comments, so parser positions can remove them without changing code.
import { constants } from 'node:fs'
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  readlink,
  symlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  assertSourceSnapshot,
  utilitySources,
} from '../quality/source-snapshot.mts'

const SOURCE_EXTENSIONS = new Set(['.mjs', '.cjs', '.mts', '.js', '.ts'])
const COPY_FLAGS = constants.COPYFILE_FICLONE

async function copyDirectoryTree(srcDir, dstDir, relPrefix, sourceFiles) {
  await mkdir(dstDir, { recursive: true })
  const entries = await readdir(srcDir, { withFileTypes: true })
  await Promise.all(
    entries.map(async entry => {
      const relative = path.join(relPrefix, entry.name)
      const srcPath = path.join(srcDir, entry.name)
      const dstPath = path.join(dstDir, entry.name)
      if (entry.isDirectory()) {
        await copyDirectoryTree(srcPath, dstPath, relative, sourceFiles)
        return
      }
      if (entry.isSymbolicLink()) {
        await symlink(await readlink(srcPath), dstPath)
        return
      }
      await copyFile(srcPath, dstPath, COPY_FLAGS)
      if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        sourceFiles.push(relative)
      }
    }),
  )
}

export function neutralizeCoverageDirectives(source, filename, parseSync) {
  const parsed = parseSync(filename, source, {
    lang: filename.endsWith('.mts') || filename.endsWith('.ts') ? 'ts' : 'js',
  })
  if (parsed.errors.length) {
    throw new Error('Cannot parse strict coverage source: ' + filename)
  }
  const directives = parsed.comments.filter(comment => {
    const normalized = comment.value.replace(/\s+/gu, ' ').trim()
    return ['istanbul', 'v8', 'c8', 'node:coverage'].some(prefix =>
      normalized.includes(prefix + ' ignore '),
    )
  })
  let output = source
  for (const comment of directives.toSorted((a, b) => b.start - a.start)) {
    const whitespace = source
      .slice(comment.start, comment.end)
      .replace(/[^\r\n]/g, ' ')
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
  const parseModulePromise = import(
    new URL('./utils-index.mjs', pathToFileURL(runtime))
  )
  const uniqueDirectories = [...new Set(directories)]
  const sourceFiles = []
  try {
    await Promise.all(
      uniqueDirectories.map(directory =>
        copyDirectoryTree(
          path.join(root, directory),
          path.join(destination, directory),
          directory,
          sourceFiles,
        ),
      ),
    )
    if (sourceVersions) {
      // Validate the copied bytes before removing any comments. A source that changed
      // during copying must not be measured under an earlier source fingerprint.
      assertSourceSnapshot(
        destination,
        sourceVersions,
        utilitySources(destination),
      )
    }
    const { parseSync } = await parseModulePromise
    const results = await Promise.all(
      sourceFiles.toSorted().map(async relative => {
        const file = path.join(destination, relative)
        const source = await readFile(file, 'utf8')
        // Every coverage directive and raw-line hint contains literal "ignore".
        if (!source.includes('ignore')) {
          return undefined
        }
        const transformed = neutralizeCoverageDirectives(
          source,
          relative,
          parseSync,
        )
        if (!transformed.directives.length) {
          return undefined
        }
        await writeFile(file, transformed.source)
        return {
          file: relative,
          directives: transformed.directives,
        }
      }),
    )
    return results.filter(Boolean)
  } catch (error) {
    await parseModulePromise.catch(() => undefined)
    throw error
  }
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
