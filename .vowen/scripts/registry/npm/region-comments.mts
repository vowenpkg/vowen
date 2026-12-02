import { isUtf8 } from 'node:buffer'
import path from 'node:path'
import { parseSync } from 'rolldown/utils'

export function normalizeBundleRegionComments(
  filename: string,
  bytes: Buffer,
): Buffer {
  if (
    !['.js', '.cjs', '.mjs'].includes(path.extname(filename)) ||
    !isUtf8(bytes)
  ) {
    return bytes
  }
  const source = bytes.toString('utf8')
  try {
    const parsed = parseSync(filename, source)
    if (parsed.errors.length) {
      return bytes
    }
    let cursor = 0
    const parts: string[] = []
    for (const comment of parsed.comments) {
      // A region marker ends at horizontal whitespace or the comment boundary.
      const regionMarker = /^#(?:end)?region(?:[ \t]|$)/
      if (comment.type !== 'Line' || !regionMarker.test(comment.value)) {
        continue
      }
      const start = source.lastIndexOf('\n', comment.start - 1) + 1
      if (!/^[ \t]*$/.test(source.slice(start, comment.start))) {
        continue
      }
      let end = comment.end
      if (source[end] === '\r') {
        end += 1
      }
      if (source[end] === '\n') {
        end += 1
      } else if (end !== source.length) {
        continue
      }
      parts.push(source.slice(cursor, start))
      cursor = end
    }
    if (cursor === 0) {
      return bytes
    }
    parts.push(source.slice(cursor))
    return Buffer.from(parts.join(''), 'utf8')
  } catch {
    return bytes
  }
}
