export interface GitignoreSections {
  vowen: string[]
  vowenAllowlist: string[]
  pack: string[]
  repo: string[]
  denyByDefault: boolean
}

export interface GitignoreParseOptions {
  unmarkedOwner?: 'vowen' | 'repo' | undefined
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
  const isChild = name === 'vowen-allowlist' || name === 'vowen-pack'
  if (stack.length && (!isChild || stack.at(-1) !== 'vowen')) {
    throw new TypeError(
      'Invalid .gitignore: nested ownership region. Balance its ownership markers.',
    )
  }
  stack.push(name)
}

function gitignoreOwner(
  stack: string[],
  defaultOwner: 'vowen' | 'repo',
): 'vowen' | 'vowenAllowlist' | 'pack' | 'repo' {
  const name = stack.at(-1)
  if (name === 'vowen-pack') {
    return 'pack'
  }
  if (name === 'vowen-allowlist') {
    return 'vowenAllowlist'
  }
  if (name === 'repo') {
    return 'repo'
  }
  return name === 'vowen' ? 'vowen' : defaultOwner
}

export function parseGitignoreSections(
  source: string,
  options?: GitignoreParseOptions | undefined,
): GitignoreSections {
  const config = { __proto__: null, ...options }
  const sections = {
    __proto__: null,
    vowen: [],
    vowenAllowlist: [],
    pack: [],
    repo: [],
    denyByDefault: false,
  } as GitignoreSections
  const stack: string[] = []
  const lines = source.split(/\r?\n/)
  const hasVowenRegion = lines.some(line =>
    /^# <\/?vowen(?:-canonical)?>$/.test(line),
  )
  const hasRepoRegion = lines.some(line =>
    /^# <\/?repo(?:-canonical)?>$/.test(line),
  )
  // Older sync-managed files marked the vowen-owned body and left repo
  // content outside it. New vowen-owned hybrids mark only repo cutouts.
  const defaultOwner =
    config.unmarkedOwner ??
    (hasVowenRegion || !hasRepoRegion ? 'repo' : 'vowen')
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    // Exact ownership tags; capture the closing slash and region name.
    const marker =
      /^# <(\/?)(vowen(?:-canonical)?|vowen-allowlist|vowen-pack|repo(?:-canonical)?)>$/.exec(
        line,
      )
    if (marker) {
      updateGitignoreOwners(stack, marker)
      continue
    }
    const owner = gitignoreOwner(stack, defaultOwner)
    if (line === '*' && (owner === 'vowen' || owner === 'repo')) {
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
      const vowen = entry.indexOf('/vowen/')
      return vowen < 0 ? entry : entry.slice(0, vowen + '/vowen'.length)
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
  vowenBlock?: string | undefined
  vowenAllowlist?: string | undefined
  packBlock?: string | undefined
  repoBlock?: string | undefined
  denyByDefault?: boolean | undefined
}): string {
  const options = { __proto__: null, ...config } as typeof config
  const current = parseGitignoreSections(options.target)
  const vowenBlockSections =
    options.vowenBlock === undefined
      ? undefined
      : parseGitignoreSections(options.vowenBlock, { unmarkedOwner: 'vowen' })
  const repoBlockSections =
    options.repoBlock === undefined
      ? undefined
      : parseGitignoreSections(options.repoBlock, { unmarkedOwner: 'repo' })
  const vowen =
    vowenBlockSections === undefined ? current.vowen : vowenBlockSections.vowen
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
      ? (vowenBlockSections?.denyByDefault ?? current.denyByDefault)
      : current.denyByDefault)
  return [
    ...(deny ? ['*', '!*/'] : []),
    ...trimGitignoreLines(vowen),
    ...(pack.length
      ? ['# <vowen-pack>', ...trimGitignoreLines(pack), '# </vowen-pack>']
      : []),
    '# <repo>',
    ...trimGitignoreLines(repo),
    '# </repo>',
    ...(allowed.length
      ? [
          '# <vowen-allowlist>',
          ...closeGitignorePackDirectories(allowed, pack),
          '# </vowen-allowlist>',
        ]
      : []),
    '',
  ].join('\n')
}
