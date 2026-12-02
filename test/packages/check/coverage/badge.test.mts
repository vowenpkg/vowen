import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as BadgeModule from '../../../../packages/check/coverage/badge.mts'

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../packages/check/coverage/badge.mts', import.meta.url),
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL &&
      specifier === '../../../.config/coverage/accumulate.mts'
    ) {
      return { shortCircuit: true, url: 'mock:coverage-accumulate' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:coverage-accumulate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const BADGE_ASSET_PATH = 'assets/coverage.svg'
          export function coverageBadgeSvg(pct) {
            return '<svg>' + pct.toFixed(1) + '%</svg>'
          }
          export function resolveCoverageBadgeSlug() {
            return 'vowenpkg/demo'
          }
          export function coverageBadgeRef(slug, _svg, assetPath) {
            return '![coverage](https://raw.githubusercontent.com/' + slug + '/main/' + assetPath + ')'
          }
          export function updateReadmeCoverageBadge(readme, picture) {
            return readme.replace('<!-- coverage -->', picture)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { SCRIPT_META, main, sourceLinePercent, updateCoverageBadge } =
  (await import(TARGET_URL)) as typeof BadgeModule

after(() => {
  hooks.deregister()
})

function captureStdout(fn: () => void): string {
  const chunks: string[] = []
  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stdout.write
  try {
    fn()
  } finally {
    process.stdout.write = origWrite
  }
  return chunks.join('')
}

describe('packages/check/coverage/badge.mts', () => {
  it('computes sourceLinePercent for src/ files and rejects invalid or empty coverage', () => {
    const root = '/tmp/badge-demo'
    const pct = sourceLinePercent(root, {
      'src/a.mts': { lines: { covered: 9, total: 10 } },
      'src/nested/b.mts': { lines: { covered: 1, total: 10 } },
      'test/a.test.mts': { lines: { covered: 0, total: 50 } },
    })
    assert.equal(pct, 50)

    assert.throws(
      () =>
        sourceLinePercent(root, {
          'test/only.test.mts': { lines: { covered: 1, total: 1 } },
        }),
      /Expected per-file line coverage/,
    )
    assert.throws(
      () =>
        sourceLinePercent(root, {
          'src/bad.mts': { lines: { covered: 5, total: 3 } },
        }),
      /Invalid line coverage/,
    )
  })

  it('writes the SVG badge and updates README.md via updateCoverageBadge', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-badge-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    mkdirSync(path.join(root, 'coverage'), { recursive: true })
    writeFileSync(
      path.join(root, 'coverage/coverage-summary.json'),
      JSON.stringify({
        'src/index.mts': { lines: { covered: 19, total: 20 } },
      }),
    )
    writeFileSync(path.join(root, 'README.md'), '# Demo\n<!-- coverage -->\n')

    updateCoverageBadge(root, 'coverage/coverage-summary.json')

    assert.equal(
      readFileSync(path.join(root, 'assets/coverage.svg'), 'utf8'),
      '<svg>95.0%</svg>',
    )
    assert.equal(
      readFileSync(path.join(root, 'README.md'), 'utf8'),
      '# Demo\n![coverage](https://raw.githubusercontent.com/vowenpkg/demo/main/assets/coverage.svg)\n',
    )
  })

  it('supports --describe, --describe --json, --help, leading --, and rejects unknown flags', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-badge-cli-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ version: '2.4.6' }),
    )

    const describeText = captureStdout(() => main(['--describe'], root))
    assert.equal(describeText.trim(), SCRIPT_META.describe)

    const describeJson = JSON.parse(
      captureStdout(() => main(['--', '--describe', '--json'], root)),
    ) as Record<string, unknown>
    assert.equal(describeJson['name'], 'badge.mts')
    assert.equal(describeJson['version'], '2.4.6')
    assert.equal(describeJson['description'], SCRIPT_META.describe)
    assert.equal(describeJson['npmScript'], 'coverage:badge')

    const helpText = captureStdout(() => main(['--help'], root))
    assert.match(helpText, /Usage: pnpm run coverage:badge/)

    assert.throws(() => main(['--unknown'], root), /Usage: node/)
    assert.throws(() => main(['a.json', 'b.json'], root), /Usage: node/)

    const dryJson = JSON.parse(
      captureStdout(() => main(['--dry-run', '--json'], root)),
    ) as Record<string, unknown>
    assert.equal(dryJson['ok'], true)
    assert.equal(dryJson['dryRun'], true)
    assert.equal(dryJson['verdict'], 'dry-run')
    assert.equal(dryJson['reportPath'], 'coverage/coverage-summary.json')

    mkdirSync(path.join(root, 'coverage'), { recursive: true })
    writeFileSync(
      path.join(root, 'coverage/coverage-summary.json'),
      JSON.stringify({
        'src/index.mts': { lines: { covered: 10, total: 10 } },
      }),
    )
    writeFileSync(path.join(root, 'README.md'), '# Demo\n<!-- coverage -->\n')
    const updatedJson = JSON.parse(
      captureStdout(() => main(['--json'], root)),
    ) as Record<string, unknown>
    assert.equal(updatedJson['ok'], true)
    assert.equal(updatedJson['verdict'], 'updated')
  })
})
