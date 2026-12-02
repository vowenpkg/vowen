import assert from 'node:assert/strict'
import { test } from 'node:test'

import { unpinnedHeadRefs } from '../../../.vowen/scripts/check/packed-readme-pins-release-refs.mts'
import { pinReadmeAssets } from '../../../.vowen/scripts/registry/pin-readme.mts'
import {
  formatHeadBadgeHtml,
  parseAllFilesLineCoverage,
  updateReadmeBadgeWithMarkdownAst,
} from '../../../scripts/cover/badges.mts'

test('updateReadmeBadgeWithMarkdownAst inserts after H1 and replaces existing badge without touching code blocks', () => {
  const fresh = '# @vowen/purl\n\nZero-dependency PURL library.\n\n```md\n![Coverage](assets/badges/purl.svg)\n```\n'
  const badge = '<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/purl.svg?v=abc123" height="20" alt="Coverage" /></picture>'
  const inserted = updateReadmeBadgeWithMarkdownAst(fresh, badge)
  assert.ok(inserted.startsWith(`# @vowen/purl\n\n${badge}\n\nZero-dependency`))
  assert.ok(inserted.includes('```md\n![Coverage](assets/badges/purl.svg)\n```'))

  const updatedBadge = '<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/purl.svg?v=def456" height="20" alt="Coverage" /></picture>'
  const replaced = updateReadmeBadgeWithMarkdownAst(inserted, updatedBadge)
  assert.equal(
    replaced,
    `# @vowen/purl\n\n${updatedBadge}\n\nZero-dependency PURL library.\n\n\`\`\`md\n![Coverage](assets/badges/purl.svg)\n\`\`\`\n`,
  )
  assert.ok(!replaced.includes('<picture><picture>'))
  assert.equal(updateReadmeBadgeWithMarkdownAst(replaced, updatedBadge), replaced)
})

test('updateReadmeBadgeWithMarkdownAst collapses nested picture wrappers and handles multiline HTML', () => {
  const badge = '<picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=new123" height="20" alt="Coverage" /></picture>'
  const nested = '# @vowen/ai\n\n<picture><picture><picture><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=old123" height="20" alt="Coverage" /></picture></picture></picture>\n\nBody.\n'
  assert.equal(
    updateReadmeBadgeWithMarkdownAst(nested, badge),
    `# @vowen/ai\n\n${badge}\n\nBody.\n`,
  )

  const multiline = '# @vowen/ai\n\n<picture>\n  <img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=old123" height="20" alt="Coverage" />\n</picture>\n\nBody.\n'
  assert.equal(
    updateReadmeBadgeWithMarkdownAst(multiline, badge),
    `# @vowen/ai\n\n${badge}\n\nBody.\n`,
  )

  const withSource = '# @vowen/ai\n\n<picture><source srcset="x" /><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=old123" height="20" alt="Coverage" /></picture>\n\nBody.\n'
  assert.equal(
    updateReadmeBadgeWithMarkdownAst(withSource, badge),
    `# @vowen/ai\n\n${badge}\n\nBody.\n`,
  )

  const withSourceSrc = '# @vowen/ai\n\n<picture><source src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=old123" /><img src="https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/badges/ai.svg?v=old123" height="20" alt="Coverage" /></picture>\n\nBody.\n'
  assert.equal(
    updateReadmeBadgeWithMarkdownAst(withSourceSrc, badge),
    `# @vowen/ai\n\n${badge}\n\nBody.\n`,
  )
})

test('pinReadmeAssets pins workspace package HEAD badge URLs to release tag', () => {
  const html = formatHeadBadgeHtml('vowenpkg/vowen', 'assets/badges/purl.svg', '<svg/>')
  const readme = `# @vowen/purl\n\n${html}\n`
  const pinned = pinReadmeAssets(readme, 'vowenpkg/vowen', 'v0.1.0')
  assert.ok(pinned.includes('https://raw.githubusercontent.com/vowenpkg/vowen/v0.1.0/assets/badges/purl.svg'))
  assert.equal(unpinnedHeadRefs(pinned, 'vowenpkg/vowen').length, 0)
})

test('parseAllFilesLineCoverage extracts line percentage from node test coverage table', () => {
  const sample = 'ℹ all files |  99.27 |    94.12 |  100.00 | \n'
  assert.equal(parseAllFilesLineCoverage(sample), 99.27)
  assert.equal(parseAllFilesLineCoverage('no table'), undefined)
})
