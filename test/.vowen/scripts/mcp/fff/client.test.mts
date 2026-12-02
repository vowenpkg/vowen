import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createFffSearchBackend } from '../../../../../.vowen/scripts/mcp/fff/client.mts'

import type { SearchAction } from '../../../../../.vowen/scripts/ai/search/types.mts'

interface FakeClientControls {
  connectCalls: number
  closeCalls: number
  transportCloseCalls: number
  toolCalls: Array<{
    name: string
    arguments: Record<string, unknown> | undefined
  }>
  tools: Array<{ name: string }>
  onListTools?: (() => void) | undefined
  onClose?: (() => Promise<void>) | undefined
  callToolHandler?: (
    params: { name: string; arguments?: Record<string, unknown> | undefined },
    options?: {
      signal?: AbortSignal | undefined
      timeout?: number | undefined
    },
  ) => Promise<unknown>
}

function createFakeDeps(overrides: Partial<FakeClientControls> = {}): {
  controls: FakeClientControls
  createClient: () => {
    client: {
      connect: (transport: unknown, options?: unknown) => Promise<void>
      listTools: (
        params?: unknown,
        options?: unknown,
      ) => Promise<{ tools: Array<{ name: string }> }>
      callTool: (
        params: {
          name: string
          arguments?: Record<string, unknown> | undefined
        },
        options?: {
          signal?: AbortSignal | undefined
          timeout?: number | undefined
        },
      ) => Promise<unknown>
      close: () => Promise<void>
    }
    transport: { close: () => Promise<void> }
  }
} {
  const controls: FakeClientControls = {
    connectCalls: 0,
    closeCalls: 0,
    transportCloseCalls: 0,
    toolCalls: [],
    tools: [{ name: 'find_files' }, { name: 'grep' }, { name: 'multi_grep' }],
    ...overrides,
  }
  return {
    controls,
    createClient: () => ({
      client: {
        async connect() {
          controls.connectCalls += 1
        },
        async listTools() {
          controls.onListTools?.()
          return { tools: controls.tools }
        },
        async callTool(params, options) {
          controls.toolCalls.push({
            name: params.name,
            arguments: params.arguments,
          })
          if (controls.callToolHandler) {
            return await controls.callToolHandler(params, options)
          }
          return { content: [{ type: 'text', text: '0 matches.' }] }
        },
        async close() {
          controls.closeCalls += 1
          if (controls.onClose) {
            await controls.onClose()
          }
        },
      },
      transport: {
        async close() {
          controls.transportCloseCalls += 1
        },
      },
    }),
  }
}

function makeTempRoot(t: test.TestContext): {
  root: string
  outside: string
} {
  const base = mkdtempSync(path.join(os.tmpdir(), 'fff-client-test-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))
  const root = path.join(base, 'repo')
  const outside = path.join(base, 'outside')
  mkdirSync(path.join(root, 'sub'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(path.join(root, 'a.ts'), 'const a = 1\n')
  writeFileSync(path.join(root, 'sub/b.ts'), 'const b = 2\n')
  writeFileSync(path.join(outside, 'secret.txt'), 'secret\n')
  symlinkSync(
    path.join(outside, 'secret.txt'),
    path.join(root, 'escape-link.txt'),
  )
  return { root, outside }
}

test('createFffSearchBackend instantiates default Client/transport and aborts cleanly when signal is pre-aborted', async t => {
  const { root } = makeTempRoot(t)
  const controller = new AbortController()
  controller.abort(new Error('pre-aborted'))

  await assert.rejects(
    createFffSearchBackend({ root, signal: controller.signal }),
    /pre-aborted/,
  )
})

test('createFffSearchBackend validates required tools, post-listTools abort, parent abort, and idempotent close', async t => {
  const { root } = makeTempRoot(t)

  const missingTools = createFakeDeps({ tools: [{ name: 'find_files' }] })
  await assert.rejects(
    createFffSearchBackend(
      { root, signal: new AbortController().signal },
      { createClient: missingTools.createClient },
    ),
    /FFF server is missing required search tools/,
  )
  assert.equal(missingTools.controls.closeCalls, 1)
  assert.equal(missingTools.controls.transportCloseCalls, 1)

  const listAbortController = new AbortController()
  const abortAfterList = createFakeDeps({
    onListTools: () => {
      listAbortController.abort(new Error('aborted during listTools'))
    },
  })
  await assert.rejects(
    createFffSearchBackend(
      { root, signal: listAbortController.signal },
      { createClient: abortAfterList.createClient },
    ),
    /aborted during listTools/,
  )
  assert.equal(abortAfterList.controls.closeCalls, 1)
  assert.equal(abortAfterList.controls.transportCloseCalls, 1)

  const parentController = new AbortController()
  const closeErrorDeps = createFakeDeps({
    onClose: async () => {
      throw new Error('client close boom')
    },
  })
  const backend = await createFffSearchBackend(
    { root, signal: parentController.signal },
    { createClient: closeErrorDeps.createClient },
  )
  parentController.abort()
  // Allow void close().catch(...) microtasks to settle.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closeErrorDeps.controls.closeCalls, 1)
  assert.equal(closeErrorDeps.controls.transportCloseCalls, 1)
  // Second close is a no-op.
  await backend.close()
  assert.equal(closeErrorDeps.controls.closeCalls, 1)

  await assert.rejects(
    backend.search(
      { id: '1', tool: 'find_files', query: 'a' },
      { signal: new AbortController().signal },
    ),
    /FFF search backend is closed/,
  )
})

test('search handles find_files, grep, multi_grep, abort signals, and argument validation', async t => {
  const { root } = makeTempRoot(t)
  const deps = createFakeDeps({
    callToolHandler: async params => {
      if (params.name === 'find_files') {
        const extra = Array.from(
          { length: 22 },
          (_, i) => `${i === 0 ? 'a.ts' : 'sub/b.ts'} git:modified`,
        ).join('\n')
        return {
          content: [
            {
              type: 'text',
              text: `\n→ hint\n22/22 matches\ncursor: next\n${extra}\n`,
            },
          ],
        }
      }
      if (params.name === 'grep') {
        const longLine = 'x'.repeat(450)
        const manyMatches = Array.from(
          { length: 22 },
          (_, i) => `  ${i + 1}: ${longLine}`,
        ).join('\n')
        return {
          content: [
            {
              type: 'text',
              text: `\n→ hint\n22/22 matches\ncursor: c\nsub/b.ts\n  10| context\n${manyMatches}\n`,
            },
          ],
        }
      }
      return { content: [{ type: 'text', text: '0 matches.' }] }
    },
  })

  const backend = await createFffSearchBackend(
    { root, signal: new AbortController().signal },
    { createClient: deps.createClient },
  )
  t.after(() => backend.close())

  const files = await backend.search(
    { id: 'f1', tool: 'find_files', query: 'a.ts' },
    { signal: new AbortController().signal },
  )
  assert.equal(files.length, 20)
  assert.deepEqual(files[0], { path: 'a.ts', text: '' })
  assert.deepEqual(files[1], { path: 'sub/b.ts', text: '' })
  assert.deepEqual(deps.controls.toolCalls[0], {
    name: 'find_files',
    arguments: { query: 'a.ts', maxResults: 20 },
  })

  const grepEvidence = await backend.search(
    { id: 'g1', tool: 'grep', query: 'const' },
    { signal: new AbortController().signal },
  )
  assert.equal(grepEvidence.length, 20)
  assert.equal(grepEvidence[0]?.path, 'sub/b.ts')
  assert.equal(grepEvidence[0]?.line, 1)
  assert.equal(grepEvidence[0]?.text.length, 400)
  assert.deepEqual(deps.controls.toolCalls[1], {
    name: 'grep',
    arguments: { query: 'const', maxResults: 20, context: 0 },
  })

  const multiEmpty = await backend.search(
    { id: 'm1', tool: 'multi_grep', query: 'const', patterns: [] },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(multiEmpty, [])
  assert.deepEqual(deps.controls.toolCalls[2], {
    name: 'multi_grep',
    arguments: { patterns: ['const'], maxResults: 20, context: 0 },
  })

  await backend.search(
    { id: 'm2', tool: 'multi_grep', query: 'const', patterns: ['foo', 'bar'] },
    { signal: new AbortController().signal },
  )
  assert.deepEqual(deps.controls.toolCalls[3], {
    name: 'multi_grep',
    arguments: { patterns: ['foo', 'bar'], maxResults: 20, context: 0 },
  })

  // Pre-aborted search signal
  const preAborted = new AbortController()
  preAborted.abort(new Error('search pre-aborted'))
  await assert.rejects(
    backend.search(
      { id: 'a1', tool: 'find_files', query: 'a' },
      { signal: preAborted.signal },
    ),
    /search pre-aborted/,
  )

  // Mid-call abort
  const midController = new AbortController()
  deps.controls.callToolHandler = async () => {
    midController.abort(new Error('mid-call abort'))
    return { content: [{ type: 'text', text: '0 results (1 indexed)' }] }
  }
  await assert.rejects(
    backend.search(
      { id: 'a2', tool: 'find_files', query: 'a' },
      { signal: midController.signal },
    ),
    /mid-call abort/,
  )

  // Argument validation errors
  await assert.rejects(
    backend.search(
      { id: 'bad1', tool: 'invalid_tool' as SearchAction['tool'], query: 'a' },
      { signal: new AbortController().signal },
    ),
    /Unknown FFF search tool/,
  )
  for (const badQuery of [
    '',
    'x'.repeat(2049),
    'bad\nquery',
    'bad\x7fquery',
    123 as unknown as string,
  ]) {
    await assert.rejects(
      backend.search(
        { id: 'badq', tool: 'grep', query: badQuery },
        { signal: new AbortController().signal },
      ),
      /Invalid FFF search query/,
    )
  }
  await assert.rejects(
    backend.search(
      {
        id: 'badp1',
        tool: 'multi_grep',
        query: 'ok',
        patterns: Array.from({ length: 13 }, (_, i) => `p${i}`),
      },
      { signal: new AbortController().signal },
    ),
    /Invalid FFF search patterns/,
  )
  await assert.rejects(
    backend.search(
      {
        id: 'badp2',
        tool: 'multi_grep',
        query: 'ok',
        patterns: ['ok', 'bad\0pattern'],
      },
      { signal: new AbortController().signal },
    ),
    /Invalid FFF search patterns/,
  )
})

test('search rejects invalid tool results, oversized responses, and unsafe or malformed paths', async t => {
  const { root } = makeTempRoot(t)
  let nextResult: unknown = {
    content: [{ type: 'text', text: '0 results (5 indexed)' }],
  }
  const deps = createFakeDeps({
    callToolHandler: async () => nextResult,
  })
  const backend = await createFffSearchBackend(
    { root, signal: new AbortController().signal },
    { createClient: deps.createClient },
  )
  t.after(() => backend.close())

  // Empty find_files response
  assert.deepEqual(
    await backend.search(
      { id: 'e1', tool: 'find_files', query: 'none' },
      { signal: new AbortController().signal },
    ),
    [],
  )

  // Invalid tool result shapes
  for (const invalid of [
    null,
    'string',
    {},
    { content: [], isError: true },
    { content: 'not-array' },
    { content: [] },
  ]) {
    nextResult = invalid
    await assert.rejects(
      backend.search(
        { id: 'inv', tool: 'find_files', query: 'x' },
        { signal: new AbortController().signal },
      ),
      /FFF returned an invalid tool result/,
    )
  }

  for (const badBlock of [
    null,
    {},
    { type: 'image', text: 'x' },
    { type: 'text' },
    { type: 'text', text: 42 },
    { type: 'text', text: 'a'.repeat(64 * 1024 + 1) },
  ]) {
    nextResult = { content: [badBlock] }
    await assert.rejects(
      backend.search(
        { id: 'blk', tool: 'find_files', query: 'x' },
        { signal: new AbortController().signal },
      ),
      /FFF returned an invalid or oversized text result/,
    )
  }

  // parseFindFiles errors and checkedPath checks
  for (const ambiguous of ['not-git-formatted', ' git:clean']) {
    nextResult = { content: [{ type: 'text', text: ambiguous }] }
    await assert.rejects(
      backend.search(
        { id: 'amb', tool: 'find_files', query: 'x' },
        { signal: new AbortController().signal },
      ),
      /FFF returned an ambiguous file result/,
    )
  }

  for (const invalidPath of [
    'a\0b.ts git:clean',
    '/abs/path.ts git:clean',
    '../outside.ts git:clean',
    'sub/../outside.ts git:clean',
  ]) {
    nextResult = { content: [{ type: 'text', text: invalidPath }] }
    await assert.rejects(
      backend.search(
        { id: 'ip', tool: 'find_files', query: 'x' },
        { signal: new AbortController().signal },
      ),
      /FFF returned an invalid path/,
    )
  }

  for (const outsidePath of ['. git:clean', 'escape-link.txt git:clean']) {
    nextResult = { content: [{ type: 'text', text: outsidePath }] }
    await assert.rejects(
      backend.search(
        { id: 'op', tool: 'find_files', query: 'x' },
        { signal: new AbortController().signal },
      ),
      /FFF returned a path outside the search root/,
    )
  }

  // parseGrep error branches
  nextResult = { content: [{ type: 'text', text: '  12: orphan match' }] }
  await assert.rejects(
    backend.search(
      { id: 'gm1', tool: 'grep', query: 'x' },
      { signal: new AbortController().signal },
    ),
    /FFF returned a match without a file/,
  )

  nextResult = {
    content: [{ type: 'text', text: 'a.ts\n  unrecognized indented line' }],
  }
  await assert.rejects(
    backend.search(
      { id: 'gm2', tool: 'grep', query: 'x' },
      { signal: new AbortController().signal },
    ),
    /FFF returned an ambiguous grep result/,
  )
})
