import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT, TEMPLATE_BASE_DIR } from '../../paths.mts'
import { sharedClaudeHooksVowenPath } from '../../paths/util.mts'
import type { McpToolResult } from '../protocol.mts'

type HookBypassGuide = {
  readonly aliases: readonly string[]
  readonly name: string
  readonly phrase: string
  readonly source: string
  readonly searchable: string
}

const bypassPhrasePattern = /Allow\s+[a-z0-9]+(?:-[a-z0-9]+)*\s+bypass/giu

function normalizeSearch(value: string): string[] {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter(token => token.length > 1)
}

function phrasesIn(text: string): string[] {
  const phrases = new Set<string>()
  for (const match of text.matchAll(bypassPhrasePattern)) {
    phrases.add(match[0]!)
  }
  return [...phrases]
}

function bypassSection(text: string): string | undefined {
  const heading = /^#{1,3}\s+Bypass\b[^\n]*\n?/imu.exec(text)
  if (!heading) {
    return undefined
  }
  const start = heading.index + heading[0].length
  const nextHeading = /^#{1,3}\s+/mu.exec(text.slice(start))
  const end = nextHeading ? start + nextHeading.index : text.length
  return text.slice(start, end)
}

function canonicalPhrase(text: string, phrases: readonly string[]): string {
  // The named capture extracts the phrase only when the README marks it canonical.
  const marked = text.match(
    /canonical phrase\s+`(?<phrase>Allow\s+[a-z0-9]+(?:-[a-z0-9]+)*\s+bypass)`/iu,
  )?.groups?.['phrase']
  if (marked) {
    return marked
  }
  const section = bypassSection(text)
  const sectionPhrase = section ? phrasesIn(section)[0] : undefined
  return sectionPhrase ?? phrases[0] ?? ''
}

function hookGuide(
  root: string,
  hookName: string,
  markdown: string,
): HookBypassGuide | undefined {
  const phrases = phrasesIn(markdown)
  const phrase = canonicalPhrase(markdown, phrases)
  if (!phrase) {
    return undefined
  }
  const source = path.relative(
    REPO_ROOT,
    path.join(sharedClaudeHooksVowenPath(root), hookName, 'README.md'),
  )
  return Object.setPrototypeOf(
    {
      aliases: phrases.filter(candidate => candidate !== phrase),
      name: hookName,
      phrase,
      source,
      searchable: normalizeSearch(
        `${hookName} ${markdown.slice(0, 600)} ${phrases.join(' ')}`,
      ).join(' '),
    },
    null,
  )
}

function readRootGuides(root: string): HookBypassGuide[] {
  const hooksRoot = sharedClaudeHooksVowenPath(root)
  if (!existsSync(hooksRoot) || !lstatSync(hooksRoot).isDirectory()) {
    return []
  }
  const guides: HookBypassGuide[] = []
  const entries = readdirSync(hooksRoot, { withFileTypes: true })
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const entry = entries[index]!
    if (!entry.isDirectory()) {
      continue
    }
    const readmePath = path.join(hooksRoot, entry.name, 'README.md')
    if (!existsSync(readmePath) || !lstatSync(readmePath).isFile()) {
      continue
    }
    const markdown = readFileSync(readmePath, 'utf8')
    const guide = hookGuide(root, entry.name, markdown)
    if (guide) {
      guides.push(guide)
    }
  }
  return guides
}

function localHookGuides(): HookBypassGuide[] {
  const guides = readRootGuides(REPO_ROOT)
  if (
    TEMPLATE_BASE_DIR !== REPO_ROOT &&
    existsSync(sharedClaudeHooksVowenPath(TEMPLATE_BASE_DIR))
  ) {
    const names = new Set(guides.map(guide => guide.name))
    for (const guide of readRootGuides(TEMPLATE_BASE_DIR)) {
      if (!names.has(guide.name)) {
        guides.push(guide)
      }
    }
  }
  return guides
}

export function hookBypassGuidance(
  args: Readonly<Record<string, unknown>>,
): McpToolResult {
  const query = args['query']
  if (typeof query !== 'string' || query.trim() === '') {
    return Object.setPrototypeOf(
      {
        content: [
          {
            type: 'text',
            text: 'Hook bypass lookup needs a guard name or blocked action as query.',
          },
        ],
        isError: true,
      },
      null,
    )
  }
  const tokens = normalizeSearch(query)
  const matches = localHookGuides()
    .map(guide =>
      Object.setPrototypeOf(
        {
          guide,
          score: tokens.filter(token => guide.searchable.includes(token))
            .length,
        },
        null,
      ),
    )
    .filter(match => match.score > 0)
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        left.guide.name.localeCompare(right.guide.name),
    )
    .slice(0, 8)
  if (matches.length === 0) {
    return Object.setPrototypeOf(
      {
        content: [
          {
            type: 'text',
            text: `No local Vowen hook bypass documentation matches "${query.trim()}".`,
          },
        ],
      },
      null,
    )
  }
  const lines = matches.map(({ guide }) => {
    const aliases = guide.aliases.length
      ? `; also documented: ${guide.aliases.join(', ')}`
      : ''
    return `${guide.name}: ${guide.phrase}${aliases}\nSource: ${guide.source}`
  })
  return Object.setPrototypeOf(
    {
      content: [
        {
          type: 'text',
          text: `${lines.join('\n\n')}\n\nLookup only; this does not authorize or bypass the hook.`,
        },
      ],
    },
    null,
  )
}
