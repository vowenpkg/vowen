import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { realpathSync } from 'node:fs'
import path from 'node:path'

import { fffMcpArgs, fffMcpEnv, resolveFffCommand } from './run.mts'

import type {
  SearchAction,
  SearchBackend,
  SearchEvidence,
} from '../../ai/search/types.mts'

const MAX_RESULTS = 20
const MAX_RESULT_BYTES = 64 * 1024
const MAX_EXCERPT_LENGTH = 400
const REQUEST_TIMEOUT_MS = 15_000
const TOOL_NAMES = ['find_files', 'grep', 'multi_grep'] as const

type FffClient = Pick<Client, 'connect' | 'listTools' | 'callTool' | 'close'>
type FffTransport = Pick<StdioClientTransport, 'close'>

export interface FffClientDependencies {
  readonly createClient?:
    | (() => {
        readonly client: FffClient
        readonly transport: FffTransport
      })
    | undefined
}

function checkedPath(root: string, candidate: string): string {
  if (
    !candidate ||
    candidate.includes('\0') ||
    path.isAbsolute(candidate) ||
    candidate.split(/[\\/]/).includes('..')
  ) {
    throw new Error('FFF returned an invalid path')
  }
  const resolved = path.resolve(root, candidate)
  const relative = path.relative(root, resolved)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new Error('FFF returned a path outside the search root')
  }
  const real = realpathSync(resolved)
  const realRelative = path.relative(root, real)
  if (
    !realRelative ||
    realRelative === '..' ||
    realRelative.startsWith(`..${path.sep}`)
  ) {
    throw new Error('FFF returned a path outside the search root')
  }
  return relative.split(path.sep).join('/')
}

function extractText(result: unknown): string {
  if (typeof result !== 'object' || result === null || !('content' in result)) {
    throw new Error('FFF returned an invalid tool result')
  }
  const { content, isError } = result as {
    readonly content: unknown
    readonly isError?: unknown | undefined
  }
  if (isError === true || !Array.isArray(content) || content.length !== 1) {
    throw new Error('FFF returned an invalid tool result')
  }
  const block: unknown = content[0]
  if (
    typeof block !== 'object' ||
    block === null ||
    !('type' in block) ||
    block.type !== 'text' ||
    !('text' in block) ||
    typeof block.text !== 'string' ||
    Buffer.byteLength(block.text) > MAX_RESULT_BYTES
  ) {
    throw new Error('FFF returned an invalid or oversized text result')
  }
  return block.text
}

function parseFindFiles(root: string, text: string): readonly SearchEvidence[] {
  if (/^0 results \(\d+ indexed\)$/.test(text)) {
    return []
  }
  const evidence: SearchEvidence[] = []
  const lines = text.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (
      !line ||
      line.startsWith('→ ') ||
      /^\d+\/\d+ matches/.test(line) ||
      line.startsWith('cursor: ')
    ) {
      continue
    }
    // The suffix is FFF's Git status marker; the preceding text is the full filename.
    const match =
      /^(.*?) git:(?:clean|ignored|modified|staged|untracked)$/.exec(line)
    if (!match?.[1]) {
      throw new Error('FFF returned an ambiguous file result')
    }
    const file = checkedPath(root, match[1])
    evidence.push({ path: file, text: '' })
    if (evidence.length >= MAX_RESULTS) {
      break
    }
  }
  return evidence
}

function parseGrep(root: string, text: string): readonly SearchEvidence[] {
  if (text === '0 matches.') {
    return []
  }
  const evidence: SearchEvidence[] = []
  let file: string | undefined
  const lines = text.split(/\r?\n/)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    if (
      !line ||
      line.startsWith('→ ') ||
      /^\d+\/\d+ matches/.test(line) ||
      line.startsWith('cursor: ')
    ) {
      continue
    }
    if (/^\s+\d+\|/.test(line)) {
      continue
    }
    // Grep uses an indented line number, colon, and excerpt for each match.
    const match = /^\s+(\d+): (.*)$/.exec(line)
    if (match) {
      if (!file) {
        throw new Error('FFF returned a match without a file')
      }
      evidence.push({
        path: file,
        line: Number(match[1]),
        text: match[2]!.slice(0, MAX_EXCERPT_LENGTH),
      })
      if (evidence.length >= MAX_RESULTS) {
        break
      }
      continue
    }
    if (/^\s/.test(line)) {
      throw new Error('FFF returned an ambiguous grep result')
    }
    file = checkedPath(root, line)
  }
  return evidence
}

function argumentsFor(action: SearchAction): Record<string, unknown> {
  if (!TOOL_NAMES.includes(action.tool)) {
    throw new Error('Unknown FFF search tool')
  }
  if (!validTerm(action.query)) {
    throw new Error('Invalid FFF search query')
  }
  if (action.tool === 'find_files') {
    return { query: action.query, maxResults: MAX_RESULTS }
  }
  if (action.tool === 'grep') {
    return { query: action.query, maxResults: MAX_RESULTS, context: 0 }
  }
  const patterns = action.patterns?.length ? action.patterns : [action.query]
  if (patterns.length > 12 || patterns.some(pattern => !validTerm(pattern))) {
    throw new Error('Invalid FFF search patterns')
  }
  return { patterns, maxResults: MAX_RESULTS, context: 0 }
}

function validTerm(term: unknown): term is string {
  if (typeof term !== 'string' || term.length === 0 || term.length > 2048) {
    return false
  }
  for (let index = 0; index < term.length; index += 1) {
    const code = term.charCodeAt(index)
    if (code < 32 || code === 127) {
      return false
    }
  }
  return true
}

export async function createFffSearchBackend(
  config: { readonly root: string; readonly signal: AbortSignal },
  dependencies: FffClientDependencies = {},
): Promise<SearchBackend> {
  const safeConfig = { __proto__: null, ...config }
  const { root: rootPath, signal: parentSignal } = safeConfig
  const root = realpathSync(rootPath)
  const ownedAbort = new AbortController()
  const signal = AbortSignal.any([parentSignal, ownedAbort.signal])
  const transport = new StdioClientTransport({
    command: resolveFffCommand(),
    args: fffMcpArgs(['--no-watch', root]),
    cwd: root,
    env: fffMcpEnv() as Record<string, string>,
    stderr: 'ignore',
    maxBufferSize: MAX_RESULT_BYTES + 4096,
  })
  const created = dependencies.createClient?.() ?? {
    client: new Client({ name: 'vowen-fff-search', version: '1.0.0' }),
    transport,
  }
  const client = created.client
  const activeTransport = created.transport
  let closed = false
  async function close(): Promise<void> {
    if (closed) {
      return
    }
    closed = true
    parentSignal.removeEventListener('abort', onAbort)
    ownedAbort.abort()
    try {
      await client.close()
    } finally {
      await activeTransport.close()
    }
  }
  function onAbort(): void {
    void close().catch(() => {})
  }
  try {
    signal.throwIfAborted()
    await client.connect(activeTransport as StdioClientTransport, {
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    })
    const listed = await client.listTools(undefined, {
      signal,
      timeout: REQUEST_TIMEOUT_MS,
    })
    const names = new Set(listed.tools.map(tool => tool.name))
    if (TOOL_NAMES.some(name => !names.has(name))) {
      throw new Error('FFF server is missing required search tools')
    }
    signal.throwIfAborted()
    parentSignal.addEventListener('abort', onAbort, { once: true })
  } catch (error) {
    await close()
    throw error
  }
  return {
    async search(action, searchOptions) {
      if (closed) {
        throw new Error('FFF search backend is closed')
      }
      const callSignal = AbortSignal.any([signal, searchOptions.signal])
      callSignal.throwIfAborted()
      const result = await client.callTool(
        { name: action.tool, arguments: argumentsFor(action) },
        { signal: callSignal, timeout: REQUEST_TIMEOUT_MS },
      )
      callSignal.throwIfAborted()
      const text = extractText(result)
      return action.tool === 'find_files'
        ? parseFindFiles(root, text)
        : parseGrep(root, text)
    },
    close,
  }
}
