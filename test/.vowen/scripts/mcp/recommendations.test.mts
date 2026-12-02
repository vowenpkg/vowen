import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { VowenRoute } from '../../../../.vowen/scripts/mcp/routing.mts'

const MOCK_KEY = Symbol.for('vowen.test.mcpRecommendationsMocks')

interface RecommendationsMockState {
  routeCalls: string[]
  routeHandler: (task: string) => VowenRoute
}

const defaultRoute = (): VowenRoute => ({
  status: 'no_match',
  executed: false,
  candidates: [],
  diagnostics: [],
  nextStep: 'none',
})

const mockState: RecommendationsMockState = {
  routeCalls: [],
  routeHandler: defaultRoute,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mcp-routing') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpRecommendationsMocks')]
          export function routeVowenTask(task) {
            state.routeCalls.push(task)
            return state.routeHandler(task)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/mcp/recommendations.mts') &&
      specifier === './routing.mts'
    ) {
      return { shortCircuit: true, url: 'mock:mcp-routing' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  MCP_RECOMMENDATIONS,
  MCP_RECOMMEND_TOOL,
  formatMcpRecommendations,
  recommendMcpServers,
  recommendMcpToolResult,
} = await import('../../../../.vowen/scripts/mcp/recommendations.mts')

test.after(() => {
  hooks.deregister()
})

test('MCP_RECOMMEND_TOOL defines read-only schema and re-exports catalog', () => {
  assert.equal(MCP_RECOMMEND_TOOL.name, 'recommend_mcp')
  assert.deepEqual(MCP_RECOMMEND_TOOL.annotations, { readOnlyHint: true })
  assert.equal(MCP_RECOMMEND_TOOL.inputSchema.type, 'object')
  assert.deepEqual(MCP_RECOMMEND_TOOL.inputSchema.required, ['task'])
  assert.equal(MCP_RECOMMEND_TOOL.inputSchema.additionalProperties, false)
  assert.ok(MCP_RECOMMENDATIONS.length > 0)
})

test('recommendMcpServers matches normalized task terms and respects word boundaries', () => {
  assert.deepEqual(recommendMcpServers(''), [])
  assert.deepEqual(recommendMcpServers('   ---!!!   '), [])
  assert.deepEqual(recommendMcpServers('completely unrelated task'), [])
  assert.deepEqual(recommendMcpServers('slacker'), [])

  const onePasswordMatches = recommendMcpServers('  --1Password!!  ')
  assert.deepEqual(
    onePasswordMatches.map(item => item.label),
    ['1Password'],
  )

  const multiMatches = recommendMcpServers('Check code search and slack thread')
  assert.deepEqual(
    multiMatches.map(item => item.label),
    ['FFF', 'Slack'],
  )

  const bypassMatches = recommendMcpServers('Find the hook bypass phrase')
  assert.deepEqual(
    bypassMatches.map(item => item.label),
    ['Vowen'],
  )
})

test('formatMcpRecommendations formats empty, single, and multiple matches', () => {
  assert.equal(
    formatMcpRecommendations([]),
    'No specialized MCP server matches this task.',
  )

  const single = recommendMcpServers('1password')
  assert.equal(
    formatMcpRecommendations(single),
    '1Password: mcp__vowen-1password__…. Read approved vault fields without placing secrets in commands or files.',
  )

  const multiPrefix = recommendMcpServers('browser automation')
  assert.equal(
    formatMcpRecommendations(multiPrefix),
    'Browser: mcp__vowen-agent-browser__… or mcp__vowen-browser__…. Use OpenCode Browse through vowen-browser for read-only work in the paired Chrome session. Use agent-browser for isolated flows and browser verification.',
  )

  const combined = formatMcpRecommendations([...single, ...multiPrefix])
  assert.equal(combined.split('\n').length, 2)
})

test('recommendMcpToolResult validates task and returns routed JSON', () => {
  mockState.routeCalls = []
  mockState.routeHandler = defaultRoute

  for (const badArgs of [
    {},
    { task: '' },
    { task: '   ' },
    { task: 123 },
    { task: null },
  ]) {
    const result = recommendMcpToolResult(badArgs)
    assert.equal(result.isError, true)
    assert.equal(result.content.length, 1)
    assert.equal(result.content[0]?.type, 'text')
    assert.match(result.content[0]?.text ?? '', /empty task/)
  }
  assert.deepEqual(mockState.routeCalls, [])

  const expectedRoute: VowenRoute = {
    status: 'matched',
    executed: false,
    candidates: [
      {
        kind: 'mcp',
        name: 'Slack',
        evidence: ['task term slack'],
        availability: 'configured',
        serverNames: ['vowen-slack'],
        toolPrefixes: ['mcp__vowen-slack__'],
      },
    ],
    diagnostics: [],
    nextStep: 'Use mcp__vowen-slack__ tools.',
  }
  mockState.routeHandler = () => expectedRoute

  const result = recommendMcpToolResult({ task: 'read slack channel' })
  assert.equal(result.isError, undefined)
  assert.deepEqual(mockState.routeCalls, ['read slack channel'])
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0]?.type, 'text')
  assert.deepEqual(JSON.parse(result.content[0]?.text ?? ''), expectedRoute)
})
