import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/mcp-tool-names-are-conventional/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('mcp-tool-names-are-conventional', () => {
  it('enforces snake_case, non-facade, non-redundant-prefix MCP tool names', () => {
    new RuleTester().run('mcp-tool-names-are-conventional', rule, {
      valid: [
        {
          code: "export const tools = [{ name: 'list_packages', inputSchema: {} }, { name: 'check_score', inputSchema: {} }]\n",
        },
        {
          code: "export const singleWordTools = [{ name: 'check', inputSchema: {} }, { name: 'scan', inputSchema: {} }]\n",
        },
        {
          code: "const base = { description: 'ok' }\nexport const spreadTool = { ...base, 'name': 'list_packages', 'inputSchema': {} }\n",
        },
        {
          code: 'export const dynamicTool = { ...base, inputSchema: {}, name: toolName }\n',
        },
        {
          code: "const other = new Helper('vowen')\nconst s = new McpServer({ version: '1.0.0' })\nexport const tools = [{ name: 'vowen_check', inputSchema: {} }]\n",
        },
        {
          code: "export const other = { name: 'NotATool' }\n",
        },
      ],
      invalid: [
        {
          code: "export const t = { name: 'discover', inputSchema: {} }\n",
          errors: [{ messageId: 'facadeName' }],
        },
        {
          code: "export const t = { name: 'listPackages', inputSchema: {} }\n",
          errors: [{ messageId: 'notSnakeCase' }],
        },
        {
          code: "export const t = { name: '_leading', inputSchema: {} }\n",
          errors: [{ messageId: 'notSnakeCase' }],
        },
        {
          code: "export const t = { name: 'bad__double', inputSchema: {} }\n",
          errors: [{ messageId: 'notSnakeCase' }],
        },
        {
          code: "const s = new McpServer({ name: 'vowen' })\nexport const tools = [{ name: 'vowen_check', inputSchema: {} }, { name: 'vowen_scan', inputSchema: {} }]\n",
          errors: [
            { messageId: 'repeatedPrefix' },
            { messageId: 'repeatedPrefix' },
          ],
        },
      ],
    })
  })
})
