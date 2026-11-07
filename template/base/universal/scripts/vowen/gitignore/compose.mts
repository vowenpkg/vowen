export interface GitignoreSections {
  keel: string[]
  keelAllowlist: string[]
  pack: string[]
  repo: string[]
  denyByDefault: boolean
}

export interface GitignoreParseOptions {
  unmarkedOwner?: 'keel' | 'repo' | undefined
}

function updateGitignoreOwners(stack: string[], marker: RegExpExecArray): void {
  const name = marker[2]!.replace(/-canonical$/, '')
  if (marker[1] === '/') {
    if (stack.pop() !== name) {
      throw new TypeError(
        'Invalid .gitignore: unmatched ownership marker. Balance its ownership markers.',
      )
    }
    return
  }
  const isChild = name === 'keel-allowlist' || name === 'keel-pack'
  if (stack.length && (!isChild || stack.at(-1) !== 'keel')) {
    throw new TypeError(
      'Invalid .gitignore: nested ownership region. Balance its ownership markers.',
    )
  }
  stack.push(name)
}

function gitignoreOwner(
  stack: string[],
  defaultOwner: 'keel' | 'repo',
): 'keel' | 'keelAllowlist' | 'pack' | 'repo' {
  const name = stack.at(-1)
  if (name === 'keel-pack') {
    return 'pack'
  }
  if (name === 'keel-allowlist') {
    return 'keelAllowlist'
  }
  if (name === 'repo') {
    return 'repo'
  }
  return name === 'keel' ? 'keel' : defaultOwner
}

export function parseGitignoreSections(
  source: string,
  options?: GitignoreParseOptions | undefined,
): GitignoreSections {
  const config = { __proto__: null, ...options }
  const sections = {
    __proto__: null,
    keel: [],
    keelAllowlist: [],
    pack: [],
    repo: [],
    denyByDefault: false,
  } as GitignoreSections
  const stack: string[] = []
  const lines = source.split(/\r?\n/)
  const hasKeelRegion = lines.some(line =>
    /^# <\/?keel(?:-canonical)?>$/.test(line),
  )
  const hasRepoRegion = lines.some(line =>
    /^# <\/?repo(?:-canonical)?>$/.test(line),
  )
  // Older cascade-managed files marked the keel-owned body and left repo
  // content outside it. New keel-owned hybrids mark only repo cutouts.
  const defaultOwner =
    config.unmarkedOwner ??
    (hasKeelRegion || !hasRepoRegion ? 'repo' : 'keel')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    // Exact ownership tags; capture the closing slash and region name.
    const marker =
      /^# <(\/?)(keel(?:-canonical)?|keel-allowlist|keel-pack|repo(?:-canonical)?)>$/.exec(
        line,
      )
    if (marker) {
      updateGitignoreOwners(stack, marker)
      continue
    }
    const owner = gitignoreOwner(stack, defaultOwner)
    if (line === '*' && (owner === 'keel' || owner === 'repo')) {
      sections.denyByDefault = true
    } else {
      sections[owner].push(line)
    }
  }
  if (stack.length) {
    throw new TypeError(
      'Invalid .gitignore: unclosed ownership region. Balance its ownership markers.',
    )
  }
  if (sections.denyByDefault) {
    sections.vowen = sections.vowen.filter(line => line !== '!*/')
    sections.repo = sections.repo.filter(line => line !== '!*/')
  }
  sections.vowen = trimGitignoreLines(sections.vowen)
  sections.vowenAllowlist = trimGitignoreLines(sections.vowenAllowlist)
  sections.pack = trimGitignoreLines(sections.pack)
  sections.repo = trimGitignoreLines(sections.repo)
  return sections
}

function trimGitignoreLines(lines: readonly string[]): string[] {
  const result = [...lines]
  while (result[0]?.trim() === '') {
    result.shift()
  }
  while (result.at(-1)?.trim() === '') {
    result.pop()
  }
  return result
}

function closeGitignorePackDirectories(
  allowed: readonly string[],
  pack: readonly string[],
): string[] {
  const roots = pack
    .filter(
      line =>
        line &&
        !line.startsWith('!') &&
        !line.startsWith('#') &&
        !line.includes('?') &&
        !line.includes('[') &&
        !line.includes(']'),
    )
    .map(line => {
      const entry = line
        .replace(/^\//, '')
        .replace(/\/\*$/, '')
        .replace(/\/$/, '')
      const keel = entry.indexOf('/vowen/')
      return keel < 0 ? entry : entry.slice(0, keel + '/vowen'.length)
    })
  const result: string[] = []
  const seen = new Set<string>()
  for (const line of allowed) {
    if (!seen.has(line)) {
      result.push(line)
      seen.add(line)
    }
    if (!line.startsWith('!/') || !line.endsWith('/')) {
      continue
    }
    const directory = line.slice(2, -1)
    if (
      !roots.some(
        root => directory === root || directory.startsWith(`${root}/`),
      )
    ) {
      continue
    }
    const closure = `/${directory}/*`
    if (!seen.has(closure)) {
      result.push(closure)
      seen.add(closure)
    }
  }
  return result
}

export function composeGitignore(config: {
  target: string
  keelBlock?: string | undefined
  keelAllowlist?: string | undefined
  packBlock?: string | undefined
  repoBlock?: string | undefined
  denyByDefault?: boolean | undefined
}): string {
  const options = { __proto__: null, ...config } as typeof config
  const current = parseGitignoreSections(options.target)
  const keelBlockSections =
    options.vowenBlock === undefined
      ? undefined
      : parseGitignoreSections(options.vowenBlock, { unmarkedOwner: 'keel' })
  const repoBlockSections =
    options.repoBlock === undefined
      ? undefined
      : parseGitignoreSections(options.repoBlock, { unmarkedOwner: 'repo' })
  const keel =
    keelBlockSections === undefined ? current.vowen : keelBlockSections.vowen
  const allowed =
    options.vowenAllowlist === undefined
      ? current.vowenAllowlist
      : parseGitignoreSections(options.vowenAllowlist).vowenAllowlist
  const pack =
    options.packBlock === undefined
      ? current.pack
      : parseGitignoreSections(options.packBlock).pack
  const repo =
    repoBlockSections === undefined ? current.repo : repoBlockSections.repo
  const deny =
    options.denyByDefault ??
    (options.target.trim() === ''
      ? (keelBlockSections?.denyByDefault ?? current.denyByDefault)
      : current.denyByDefault)
  return [
    ...(deny ? ['*', '!*/'] : []),
    ...trimGitignoreLines(keel),
    ...(pack.length
      ? ['# <keel-pack>', ...trimGitignoreLines(pack), '# </keel-pack>']
      : []),
    '# <repo>',
    ...trimGitignoreLines(repo),
    '# </repo>',
    ...(allowed.length
      ? [
          '# <keel-allowlist>',
          ...closeGitignorePackDirectories(allowed, pack),
          '# </keel-allowlist>',
        ]
      : []),
    '',
  ].join('\n')
}
