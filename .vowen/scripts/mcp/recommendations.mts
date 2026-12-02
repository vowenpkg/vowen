import type { McpToolResult } from './protocol.mts'
import { routeVowenTask } from './routing.mts'
import { MCP_RECOMMENDATIONS } from './recommendation-catalog.mts'
import type { McpRecommendation } from './recommendation-catalog.mts'

export { MCP_RECOMMENDATIONS } from './recommendation-catalog.mts'
export type { McpRecommendation } from './recommendation-catalog.mts'

export const MCP_RECOMMEND_TOOL = {
  annotations: { readOnlyHint: true },
  description:
    'Read-only first-line Vowen router. Distinguishes verified MCP candidates, canonical package scripts, and workflows with evidence and unknown or ambiguous branches. Never executes recommendations.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      task: {
        type: 'string',
        description:
          'Short description of the operation or information needed.',
      },
    },
    required: ['task'],
    additionalProperties: false,
  },
  name: 'recommend_mcp',
}

function normalizedTask(task: string): string {
  return task
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, ' ')
    .trim()
}

export function recommendMcpServers(
  task: string,
): readonly McpRecommendation[] {
  const normalized = normalizedTask(task)
  if (!normalized) {
    return []
  }
  return MCP_RECOMMENDATIONS.filter(recommendation =>
    recommendation.taskTerms.some(term =>
      ` ${normalized} `.includes(` ${normalizedTask(term)} `),
    ),
  )
}

export function formatMcpRecommendations(
  recommendations: readonly McpRecommendation[],
): string {
  if (recommendations.length === 0) {
    return 'No specialized MCP server matches this task.'
  }
  return recommendations
    .map(recommendation => {
      const prefixes = recommendation.toolPrefixes
        .map(prefix => `${prefix}…`)
        .join(' or ')
      return `${recommendation.label}: ${prefixes}. ${recommendation.payoff.join(' ')}`
    })
    .join('\n')
}

export function recommendMcpToolResult(
  args: Readonly<Record<string, unknown>>,
): McpToolResult {
  const task = args['task']
  if (typeof task !== 'string' || task.trim() === '') {
    return {
      content: [
        {
          type: 'text',
          text: 'MCP recommendation failed. Where: recommend_mcp task. Saw: an empty task; wanted a short operation description. Fix: pass a non-empty task.',
        },
      ],
      isError: true,
    }
  }
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(routeVowenTask(task)),
      },
    ],
  }
}
