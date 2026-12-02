import type { SearchAction } from './types.mts'

export const MAX_QUERY_BYTES = 2048
const MAX_ACTIONS = 12
const TOKEN_PATTERN = /[\p{L}\p{N}_./-]{2,64}/gu
const IGNORE = new Set([
  'about',
  'find',
  'for',
  'from',
  'in',
  'of',
  'the',
  'to',
  'where',
])

export function generateSearchActions(query: string): readonly SearchAction[] {
  if (Buffer.byteLength(query) > MAX_QUERY_BYTES || query.includes('\0')) {
    return []
  }
  const tokens = [...query.matchAll(TOKEN_PATTERN)]
    .map(match => match[0]!)
    .filter(token => !IGNORE.has(token.toLowerCase()))
  const unique = [...new Set(tokens)].slice(0, 6)
  const actions: SearchAction[] = []
  for (let index = 0, { length } = unique; index < length; index += 1) {
    const token = unique[index]!
    if (token.includes('/') || token.includes('.')) {
      actions.push({
        id: `file_${actions.length + 1}`,
        tool: 'find_files',
        query: token,
      })
    }
  }
  for (let index = 0, { length } = unique; index < length; index += 1) {
    const token = unique[index]!
    if (/^[\p{L}\p{N}_]+$/u.test(token)) {
      actions.push({
        id: `grep_${actions.length + 1}`,
        tool: 'grep',
        query: token,
      })
    }
  }
  const literalTerms = unique.filter(token => /^[\p{L}\p{N}_]+$/u.test(token))
  if (literalTerms.length > 1) {
    actions.push({
      id: `multi_${actions.length + 1}`,
      tool: 'multi_grep',
      query: literalTerms.slice(0, 4).join(' '),
      patterns: literalTerms.slice(0, 4),
    })
  }
  return actions.slice(0, MAX_ACTIONS)
}
