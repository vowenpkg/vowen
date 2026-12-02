interface RobotRule {
  readonly allow: boolean
  readonly pattern: string
}

interface RobotGroup {
  readonly agents: string[]
  readonly rules: RobotRule[]
}

export const READER_USER_AGENT = 'VowenReader'

function robotGroups(text: string): RobotGroup[] {
  const groups: RobotGroup[] = []
  let group: RobotGroup | undefined
  let rulesStarted = false
  const lines = text.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const raw = lines[index]!
    const line = raw.split('#', 1)[0]!.trim()
    const colon = line.indexOf(':')
    if (colon < 0) {
      continue
    }
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (key === 'user-agent') {
      if (!group || rulesStarted) {
        group = { agents: [], rules: [] }
        groups.push(group)
        rulesStarted = false
      }
      group.agents.push(value.toLowerCase())
    } else if (group && (key === 'allow' || key === 'disallow')) {
      rulesStarted = true
      if (value) {
        group.rules.push({ allow: key === 'allow', pattern: value })
      }
    }
  }
  return groups
}

function robotOctets(value: string): string {
  // Normalize percent-encoded octets and non-ASCII characters for path matching.
  return value.replace(/%[\da-f]{2}|[^\x00-\x7f]/giu, token => {
    if (token.startsWith('%')) {
      const character = String.fromCharCode(Number.parseInt(token.slice(1), 16))
      return /[\w.~-]/u.test(character) ? character : token.toUpperCase()
    }
    return encodeURIComponent(token)
  })
}

function robotPatternMatches(pattern: string, target: string): boolean {
  const normalized = robotOctets(pattern)
  const anchored = normalized.endsWith('$')
  const value = anchored ? normalized.slice(0, -1) : normalized
  const parts = value.split('*')
  if (!target.startsWith(parts[0]!)) {
    return false
  }
  let offset = parts[0]!.length
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index]!
    if (anchored && index === parts.length - 1) {
      return target.endsWith(part) && target.length - part.length >= offset
    }
    const found = target.indexOf(part, offset)
    if (found < 0) {
      return false
    }
    offset = found + part.length
  }
  return !anchored || offset === target.length
}

export function readerRobotsAllow(text: string, url: string): boolean {
  const agent = READER_USER_AGENT.toLowerCase()
  const groups = robotGroups(text)
  const matches = groups.map(group => ({
    __proto__: null,
    group,
    specificity: Math.max(
      -1,
      ...group.agents.map(value =>
        value === '*' ? 0 : value && agent.includes(value) ? value.length : -1,
      ),
    ),
  }))
  const specificity = Math.max(-1, ...matches.map(match => match.specificity))
  const parsed = new URL(url)
  const target = robotOctets(`${parsed.pathname}${parsed.search}`)
  let longest = -1
  let allowed = true
  for (let index = 0, count = matches.length; index < count; index += 1) {
    const match = matches[index]!
    if (match.specificity !== specificity || specificity < 0) {
      continue
    }
    const rules = match.group.rules
    for (
      let ruleIndex = 0, ruleCount = rules.length;
      ruleIndex < ruleCount;
      ruleIndex += 1
    ) {
      const rule = rules[ruleIndex]!
      if (!robotPatternMatches(rule.pattern, target)) {
        continue
      }
      const length = Buffer.byteLength(
        robotOctets(rule.pattern).replace(/\$$/, '').replace(/\*/g, ''),
      )
      if (length > longest || (length === longest && rule.allow)) {
        longest = length
        allowed = rule.allow
      }
    }
  }
  return allowed
}
