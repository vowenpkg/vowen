interface ExecToken {
  readonly end: number
  readonly kind: 'identifier' | 'literal' | 'punctuation'
  readonly start: number
  readonly value: string
}

export function codexShellCommandFromEvent(event: unknown): string | undefined {
  if (!event || typeof event !== 'object') {
    return undefined
  }
  const payload = (event as Record<string, unknown>)['payload']
  if (!payload || typeof payload !== 'object') {
    return undefined
  }
  const item = payload as Record<string, unknown>
  if (item['type'] === 'function_call') {
    if (item['name'] !== 'functions.exec_command') {
      return undefined
    }
    return nativeCommand(item['arguments'])
  }
  if (
    item['type'] !== 'custom_tool_call' ||
    item['name'] !== 'exec' ||
    typeof item['input'] !== 'string'
  ) {
    return undefined
  }
  return nestedCommand(item['input'])
}

function nativeCommand(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    const args = JSON.parse(value) as Record<string, unknown>
    return typeof args['cmd'] === 'string' ? args['cmd'] : undefined
  } catch {
    return undefined
  }
}

function nestedCommand(source: string): string | undefined {
  const tokens = tokenize(source)
  if (!tokens) {
    return undefined
  }
  const call = nestedCallIndex(tokens)
  if (call === undefined || hasShadowing(tokens)) {
    return undefined
  }
  const argument = commandArgument(tokens, call)
  if (
    !argument ||
    tokens[argument.closeIndex + 1]?.value !== ')' ||
    !endsStatement(source, tokens, argument.closeIndex + 2)
  ) {
    return undefined
  }
  return argument.command
}

function nestedCallIndex(tokens: readonly ExecToken[]): number | undefined {
  const index = nestedStatementStart(tokens)
  if (index === undefined || !isNestedCommandCall(tokens, index)) {
    return undefined
  }
  return index + 5
}

function nestedStatementStart(
  tokens: readonly ExecToken[],
): number | undefined {
  if (tokens[0]?.value === 'await') {
    return 1
  }
  if (!['const', 'let'].includes(tokens[0]?.value ?? '')) {
    return undefined
  }
  if (
    tokens[1]?.kind !== 'identifier' ||
    ['tools', 'text'].includes(tokens[1].value) ||
    tokens[2]?.value !== '=' ||
    tokens[3]?.value !== 'await'
  ) {
    return undefined
  }
  return 4
}

function isNestedCommandCall(
  tokens: readonly ExecToken[],
  index: number,
): boolean {
  if (
    tokens[index]?.value !== 'tools' ||
    tokens[index + 1]?.value !== '.' ||
    tokens[index + 2]?.value !== 'exec_command' ||
    tokens[index + 3]?.value !== '(' ||
    tokens[index + 4]?.value !== '{'
  ) {
    return false
  }
  return true
}

function commandArgument(
  tokens: readonly ExecToken[],
  start: number,
): { closeIndex: number; command: string } | undefined {
  const keys = new Set<string>()
  let command: string | undefined
  let index = start
  for (;;) {
    const property = literalProperty(tokens, index, keys)
    if (
      !property ||
      (property.key === 'cmd' && property.value.kind !== 'literal')
    ) {
      return undefined
    }
    if (property.key === 'cmd') {
      command = property.value.value
    }
    index = property.nextIndex
    if (tokens[index]?.value === '}') {
      return command ? { closeIndex: index, command } : undefined
    }
    if (tokens[index]?.value !== ',') {
      return undefined
    }
    index += 1
    if (tokens[index]?.value === '}') {
      return command ? { closeIndex: index, command } : undefined
    }
  }
}

function literalProperty(
  tokens: readonly ExecToken[],
  index: number,
  keys: Set<string>,
): { key: string; nextIndex: number; value: ExecToken } | undefined {
  const key = tokens[index]
  const value = tokens[index + 2]
  if (
    !key ||
    key.kind !== 'identifier' ||
    keys.has(key.value) ||
    tokens[index + 1]?.value !== ':' ||
    !value ||
    !['identifier', 'literal'].includes(value.kind) ||
    (value.kind === 'identifier' &&
      !['true', 'false', 'null'].includes(value.value))
  ) {
    return undefined
  }
  keys.add(key.value)
  return { key: key.value, nextIndex: index + 3, value }
}

function endsStatement(
  source: string,
  tokens: readonly ExecToken[],
  closeIndex: number,
): boolean {
  const close = tokens[closeIndex - 1]!
  const next = tokens[closeIndex]
  return (
    !next ||
    next.value === ';' ||
    /[\r\n]/u.test(source.slice(close.end, next.start))
  )
}

function hasShadowing(tokens: readonly ExecToken[]): boolean {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token.kind !== 'identifier') {
      continue
    }
    const next = tokens[index + 1]?.value ?? ''
    if (
      ['const', 'let', 'var', 'function', 'class'].includes(token.value) &&
      ['tools', 'text'].includes(next)
    ) {
      return true
    }
    if (
      ['tools', 'text'].includes(token.value) &&
      ['=', '+=', '-=', '++', '--'].includes(next)
    ) {
      return true
    }
    if (token.value === 'import' && hasImportedShadow(tokens, index)) {
      return true
    }
    if (
      token.value === 'function' &&
      hasFunctionParameterShadow(tokens, index)
    ) {
      return true
    }
    if (
      ['const', 'let', 'var'].includes(token.value) &&
      hasDestructuredShadow(tokens, index)
    ) {
      return true
    }
  }
  return false
}

function hasImportedShadow(
  tokens: readonly ExecToken[],
  index: number,
): boolean {
  return tokens
    .slice(index + 1)
    .some(
      token =>
        token.kind === 'identifier' && ['tools', 'text'].includes(token.value),
    )
}

function hasFunctionParameterShadow(
  tokens: readonly ExecToken[],
  index: number,
): boolean {
  let cursor = index + 1
  while (tokens[cursor] && tokens[cursor]?.value !== '(') {
    cursor += 1
  }
  for (
    cursor += 1;
    tokens[cursor] && tokens[cursor]?.value !== ')';
    cursor += 1
  ) {
    if (
      tokens[cursor]?.kind === 'identifier' &&
      ['tools', 'text'].includes(tokens[cursor]!.value)
    ) {
      return true
    }
  }
  return false
}

function hasDestructuredShadow(
  tokens: readonly ExecToken[],
  index: number,
): boolean {
  if (tokens[index + 1]?.value !== '{') {
    return false
  }
  for (
    let cursor = index + 2;
    tokens[cursor] && tokens[cursor]?.value !== '}';
    cursor += 1
  ) {
    if (
      tokens[cursor]?.kind === 'identifier' &&
      ['tools', 'text'].includes(tokens[cursor]!.value) &&
      tokens[cursor - 1]?.value !== '.'
    ) {
      return true
    }
  }
  return false
}

function tokenize(source: string): ExecToken[] | undefined {
  const tokens: ExecToken[] = []
  for (let index = 0; index < source.length;) {
    const character = source[index]!
    if (/\s/u.test(character)) {
      index += 1
      continue
    }
    if (character === '/' && ['/', '*'].includes(source[index + 1] ?? '')) {
      return undefined
    }
    if (character === "'" || character === '"') {
      const literal = readString(source, index, character)
      if (!literal) {
        return undefined
      }
      tokens.push(literal)
      index = literal.end
      continue
    }
    const identifier = /^[A-Za-z_$][\w$]*/u.exec(source.slice(index))?.[0]
    if (identifier) {
      const end = index + identifier.length
      tokens.push({ end, kind: 'identifier', start: index, value: identifier })
      index = end
      continue
    }
    // Integers and decimals cannot begin with a zero prefix.
    const number = /^(?:0|[1-9]\d*)(?:\.\d+)?/u.exec(source.slice(index))?.[0]
    if (number) {
      const end = index + number.length
      tokens.push({ end, kind: 'literal', start: index, value: number })
      index = end
      continue
    }
    tokens.push({
      end: index + 1,
      kind: 'punctuation',
      start: index,
      value: character,
    })
    index += 1
  }
  return tokens
}

function readString(
  source: string,
  start: number,
  quote: string,
): ExecToken | undefined {
  let value = ''
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index]!
    if (character === quote) {
      return { end: index + 1, kind: 'literal', start, value }
    }
    if (character === '\n' || character === '\r') {
      return undefined
    }
    if (character !== '\\') {
      value += character
      continue
    }
    const escaped = source[++index]
    if (escaped === undefined || escaped === '0' || /[1-9]/u.test(escaped)) {
      return undefined
    }
    value += escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped
  }
  return undefined
}
