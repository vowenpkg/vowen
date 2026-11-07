import crypto from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../paths.mts'

// A changed SVG needs a new URL so GitHub requests the updated image.
export function refreshChartReferences(
  options?: { root?: string | undefined } | undefined,
) {
  const { root = REPO_ROOT } = { ...options }
  const chartRoot = path.join(root, 'assets/repo/bench') + path.sep
  for (const relative of ['README.md', 'docs/benchmarks.md']) {
    const document = path.join(root, relative)
    const before = readFileSync(document, 'utf8')
    // Match a Markdown SVG destination and replace its optional query string.
    const after = before.replace(
      /\]\(([^\s)?]+\.svg)(?:\?[^\s)]*)?\)/g,
      (reference, href: string) => {
        const asset = path.resolve(path.dirname(document), href)
        if (!asset.startsWith(chartRoot) || !existsSync(asset)) {
          return reference
        }
        const revision = crypto
          .createHash('sha256')
          .update(readFileSync(asset))
          .digest('hex')
          .slice(0, 12)
        return `](${href}?v=${revision})`
      },
    )
    if (after !== before) {
      writeFileSync(document, after)
    }
  }
}
