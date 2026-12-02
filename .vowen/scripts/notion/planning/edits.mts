export interface PlanningContentUpdate {
  old_str: string
  new_str: string
}

export interface PlanningPageUpdate {
  page_id: string
  command: 'update_content'
  content_updates: PlanningContentUpdate[]
}

interface PlanningSection {
  start: number
  end: number
  title: string
}

function maskPlanningCode(source: string): string {
  return (
    source
      .replace(/<!--[\s\S]*?-->/gu, value => value.replace(/[^\n]/gu, ' '))
      // Match a fenced block through its equally indented closing delimiter.
      .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gmu, value =>
        value.replace(/[^\n]/gu, ' '),
      )
  )
}

function findPlanningSections(source: string): PlanningSection[] {
  const headings = [
    ...maskPlanningCode(source).matchAll(
      // Read level-two Markdown headings or multiline Notion heading tags.
      /^##[ \t]+([^\n]+)|^<h2(?:\s[^>]*)?>\s*([^<]+)<\/h2>/gmu,
    ),
  ]
  return headings.map((heading, index) => ({
    __proto__: null,
    start: heading.index,
    end: headings[index + 1]?.index ?? source.length,
    title: (heading[1] ?? heading[2] ?? '').trim(),
  }))
}

function replacePlanningPerson(
  source: string,
  personUrl: string,
  replacement: string,
): string {
  const masked = maskPlanningCode(source)
  const stack: number[] = []
  const ranges: Array<{ start: number; end: number; labelEnd: number }> = []
  // Opening list-item tags can carry attributes; closing tags end the stack frame.
  for (const token of masked.matchAll(/<li(?:\s[^>]*)?>|<\/li>/gu)) {
    if (!token[0].startsWith('</')) {
      stack.push(token.index)
      continue
    }
    const start = stack.pop()
    if (start === undefined) {
      throw new Error(
        'Unbalanced list in planning snapshot. Fetch the complete page and retry.',
      )
    }
    const end = token.index + token[0].length
    const item = source.slice(start, end)
    const label = item.match(
      // Only a leading user mention labels the item; support empty and named tags.
      /^<li(?:\s[^>]*)?>\s*(<mention\s+url="(user:\/\/[^"<>]+)"\s*(?:\/\s*>|>[^<]*<\/mention>))/u,
    )
    if (stack.length === 0 && label?.[2] === personUrl) {
      ranges.push({ start, end, labelEnd: start + label[0].length })
    }
  }
  if (stack.length || ranges.length !== 1) {
    throw new Error(
      `Expected one named list item in planning section; found ${ranges.length}. Fetch the full section and resolve missing or duplicate names.`,
    )
  }
  const range = ranges[0]!
  const oldItem = source.slice(range.start, range.end)
  if (
    /<(?:page|database|folder|synced-block|synced-block-reference|meeting-notes|custom-block)\b/u.test(
      oldItem,
    )
  ) {
    throw new Error(
      'Protected blocks in named planning section. Preserve them with a narrower manual edit.',
    )
  }
  return (
    source.slice(0, range.labelEnd) +
    '\n\n' +
    replacement.trim() +
    '\n</li>' +
    source.slice(range.end)
  )
}

export function buildPlanningPageUpdate(config: {
  pageId: string
  personUrl: string
  snapshot: string
  status: string
  plan: string
}): PlanningPageUpdate {
  const { pageId, personUrl, snapshot, status, plan } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (
    // Page identifiers are compact or hyphenated UUIDs; user URLs use hyphenated UUIDs.
    !/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/iu.test(
      pageId,
    ) ||
    !/^user:\/\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(personUrl)
  ) {
    throw new Error(
      'Invalid planning page or person identity. Supply the fetched page ID and resolved Notion user URL.',
    )
  }
  if (/<unknown\b|truncated="true"/u.test(snapshot)) {
    throw new Error(
      'Incomplete planning snapshot. Fetch all page content before preparing edits.',
    )
  }
  const content =
    snapshot.match(/<content>\n([\s\S]*?)\n<\/content>/u)?.[1] ?? snapshot
  const sections = findPlanningSections(content)
  const updates = [
    {
      // Match the meeting's status heading with an optional duration label.
      pattern: /^Status(?: updates)?(?:\s*\([^)]*\))?$/iu,
      replacement: status,
    },
    { pattern: /^Plan for the week(?:\s*\([^)]*\))?$/iu, replacement: plan },
  ]
    .filter(({ replacement }) => replacement.trim())
    .map(({ pattern, replacement }) => {
      const matches = sections.filter(section => pattern.test(section.title))
      if (matches.length !== 1) {
        throw new Error(
          'Missing or ambiguous planning heading. Fetch a page with one Status and one Plan for the week section.',
        )
      }
      const section = matches[0]!
      const oldText = content.slice(section.start, section.end)
      const newText = replacePlanningPerson(oldText, personUrl, replacement)
      return { __proto__: null, old_str: oldText, new_str: newText }
    })
    .filter(update => update.old_str !== update.new_str)
  return {
    page_id: pageId,
    command: 'update_content',
    content_updates: updates,
  }
}
