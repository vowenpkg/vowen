export const FALLOW_TOOLS = [
  {
    name: 'analyze',
    description:
      'Find dead code in this checkout using the configured check:deadcode scope. Public APIs remain protected; findings do not authorize deletion.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'find_duplicates',
    description:
      'Find deterministic duplication using check:duplication defaults. Excludes generated and vowen mirrors. No model setup or source edits.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
]
