import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

import { parseSync } from 'rolldown/utils'

export interface Finding {
  severity: 'error' | 'warn'
  category: string
  target: string
  msg: string
}

/**
 * Audit one hook's README.md: present, and long enough to document the hook.
 */
export function auditHookReadme(
  readme: string,
  hook: string,
  findings: Finding[],
): void {
  if (!existsSync(readme)) {
    findings.push({
      severity: 'warn',
      category: 'hook',
      target: hook,
      msg: 'missing README.md',
    })
    return
  }
  const text = readFileSync(readme, 'utf8').trim()
  if (text.length < 100) {
    findings.push({
      severity: 'warn',
      category: 'hook',
      target: hook,
      msg: `README.md is very short (${text.length} chars)`,
    })
  }
}

/**
 * A hook may point to shared guidance in its leading source comments instead
 * of maintaining a duplicate README. Invalid explicit references stay visible.
 */
export function auditHookDocumentation(
  readme: string,
  source: string,
  root: string,
  hook: string,
  findings: Finding[],
): void {
  const parsed = parseSync('hook.mts', source)
  const firstStatement = parsed.program.body[0]?.start ?? source.length
  const markers = parsed.comments
    .filter(comment => comment.start < firstStatement)
    .flatMap(comment => {
      // Each marker occupies its own line; JSDoc lines may have a leading star.
      return [
        ...comment.value.matchAll(
          /^[ \t]*\*?[ \t]*@hook-doc\b(?<reference>[^\n]*)/gm,
        ),
      ]
    })
  if (markers.length === 0) {
    auditHookReadme(readme, hook, findings)
    return
  }
  const reference = (markers[0]?.groups?.['reference'] ?? '').trim()
  // Only canonical topic paths are allowed; no anchors, URLs, or traversal.
  const topicPath =
    /^docs\/(?:vowen|repo)\/agents\.md\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.md$/
  let valid = markers.length === 1 && topicPath.test(reference)
  if (valid) {
    try {
      const target = realpathSync(path.join(root, reference))
      const relative = path.relative(realpathSync(root), target)
      valid =
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative) &&
        statSync(target).isFile() &&
        readFileSync(target, 'utf8').trim().length >= 100
    } catch {
      valid = false
    }
  }
  if (!valid) {
    findings.push({
      severity: 'warn',
      category: 'hook',
      target: hook,
      msg: `invalid @hook-doc reference: ${reference || '(empty)'}`,
    })
  }
}
