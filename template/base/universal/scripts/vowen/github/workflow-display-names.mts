/**
 * Proper names and acronyms retain their spelling in sentence-case labels.
 */
export const CASING_EXCEPTIONS: readonly string[] = [
  'ARM64',
  'Actions',
  'Bun',
  'C++',
  'CA',
  'CI',
  'CLI',
  'CPU',
  'Cargo',
  'Cargo.toml',
  'Chrome',
  'Claude',
  'CodeQL',
  'Depot',
  'GHCR',
  'GPG',
  'GitHub',
  'Go',
  'Google',
  'Homebrew',
  'JS',
  'JSON',
  'JavaScript',
  'Linux',
  'Node.js',
  'OIDC',
  'PR',
  'Perry',
  'QEMU',
  'Rust',
  'SFW',
  'SHA',
  'TLS',
  'UUID',
  'Windows',
  'YAML',
  'libFuzzer',
  'macOS',
  'npm',
  'odai',
  'pnpm',
  'uv',
]

/**
 * The exception spelling for `word`, or undefined when it has none.
 */
export function casingException(word: string): string | undefined {
  const lower = word.toLowerCase()
  for (let i = 0, { length } = CASING_EXCEPTIONS; i < length; i += 1) {
    const exception = CASING_EXCEPTIONS[i]!
    if (exception.toLowerCase() === lower) {
      return exception
    }
  }
  return undefined
}

export function isWorkflowIcon(icon: string): boolean {
  const points = Array.from(icon)
  return (
    points.length === 1 &&
    (icon.codePointAt(0) ?? 0) > 0xff_ff &&
    /^\p{Extended_Pictographic}$/u.test(icon)
  )
}

export function startsWithEmoji(name: string): boolean {
  return isWorkflowIcon(name.split(' ')[0] ?? '')
}

export function splitDisplayName(name: string): {
  emoji: string
  words: string[]
} {
  const trimmed = name.trim()
  const tokens = trimmed ? trimmed.split(/\s+/u) : []
  const head = tokens[0] ?? ''
  if (!/^\p{Extended_Pictographic}/u.test(head)) {
    return { emoji: '', words: tokens }
  }
  return { emoji: head, words: tokens.slice(1) }
}

export function sentenceCaseLabel(label: string): string {
  let first = true
  return label.replace(
    /\$\{\{[\s\S]*?\}\}|[\p{L}][\p{L}\p{N}.+_-]*/gu,
    word => {
      if (word.startsWith('${{')) {
        return word
      }
      const exception = casingException(word)
      const lower = word.toLowerCase()
      const result =
        exception ??
        (first ? `${lower[0]!.toUpperCase()}${lower.slice(1)}` : lower)
      first = false
      return result
    },
  )
}

/**
 * The canonical spelling of a workflow display name.
 *
 * Returns the input unchanged when it is already canonical, so a caller can
 * compare rather than track a separate "is it correct" flag.
 */
export function canonicalDisplayName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function displayNameViolation(name: string): string | undefined {
  const canonical = canonicalDisplayName(name)
  if (!/^[a-z][a-z0-9-]*: [a-z0-9][a-z0-9 .+/-]*$/u.test(name)) {
    return 'requires lowercase <type>: <description> form without emoji'
  }
  if (canonical !== name || name.endsWith(' ')) {
    return `not canonical; expected ${canonical.trim()}`
  }
  return undefined
}

export function workflowFilenameForDisplayName(name: string): string {
  return `${name.replace(': ', '-').replaceAll(' ', '-')}.yml`
}

export function jobDisplayNameViolation(name: unknown): string | undefined {
  if (typeof name !== 'string' || !/^[A-Z]/u.test(name)) {
    return 'requires an explicit name starting with a capital letter'
  }
  // Reject icons, regional flags, modifiers, joiners, selectors, keycaps, and tags.
  if (
    /\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u200d|\ufe0e|\ufe0f|\u20e3|[\u{e0020}-\u{e007f}]/u.test(
      name,
    )
  ) {
    return 'must not contain emojis or emoji sequence components'
  }
  if (name.trim() !== name || /[^\S ]/u.test(name)) {
    return 'must not contain outer whitespace or line breaks'
  }
  const canonical = sentenceCaseLabel(name)
  if (canonical !== name) {
    return `must use sentence case; expected ${canonical}`
  }
  return undefined
}

export function runDisplayNameViolation(name: unknown): string | undefined {
  if (typeof name !== 'string') {
    return 'requires an explicit string run name'
  }
  // Request IDs and full source hashes belong to verified protocol artifacts.
  if (
    /correlationId|client_payload\.revision\b|workflow_run\.head_sha\b|github\.sha\b|\b[a-f\d]{40}\b|\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b/iu.test(
      name,
    )
  ) {
    return 'must use a compact revision label without request UUIDs or full hashes'
  }
  if (name.startsWith('${{')) {
    const formats = [...name.matchAll(/\bformat\('([^']+)'/gu)]
    if (!formats.length) {
      return 'requires a literal label or a format label before dynamic values'
    }
    for (let i = 0, { length } = formats; i < length; i += 1) {
      const format = formats[i]!
      const problem = conventionalRunLabelViolation(format[1] ?? '')
      if (problem) {
        return problem
      }
    }
    return undefined
  }
  return conventionalRunLabelViolation(name)
}

function conventionalRunLabelViolation(name: string): string | undefined {
  const literal = name
    .replace(/\$\{\{[\s\S]*?\}\}/gu, 'value')
    .replace(/\{\d+\}/gu, 'value')
  if (
    !/^[a-z][a-z0-9-]*: [a-z0-9][a-z0-9 .+/#()-]*$/u.test(literal) ||
    literal !== literal.toLowerCase()
  ) {
    return 'requires a lowercase <type>: <description> label'
  }
  return undefined
}

export function stepDisplayNameViolation(
  name: unknown,
  options: { uses?: unknown | undefined } = {},
): string | undefined {
  const problem = jobDisplayNameViolation(name)
  if (problem || typeof name !== 'string') {
    return problem
  }
  if (
    options.uses === './.github/actions/vowen/setup-and-install' &&
    name !== 'Set up and install'
  ) {
    return 'must name setup-and-install steps Set up and install'
  }
  return name.replace(/\$\{\{[\s\S]*?\}\}/gu, '').length > 64
    ? 'must keep its literal label within 64 characters'
    : undefined
}

export function matrixDisplayNameViolation(name: unknown): string | undefined {
  if (typeof name !== 'string') {
    return 'requires an explicit target label'
  }
  const targets = name.match(/\$\{\{\s*matrix\.[A-Za-z][\w]*\s*\}\}/gu) ?? []
  return targets.length === 0 || (name.includes('(') && name.endsWith(')'))
    ? undefined
    : 'must display explicit matrix dimensions in parentheses'
}
