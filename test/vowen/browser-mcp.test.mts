import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BROWSER_MCP_TOOL_DEFINITIONS,
  handleBrowserMcpRequest,
} from '../../.vowen/scripts/mcp/browser/run.mts'

describe('paired Chrome Browse MCP facade', () => {
  it('exposes only bounded, read-only browser operations', async () => {
    const names = BROWSER_MCP_TOOL_DEFINITIONS.map(tool => tool.name)
    assert.deepEqual(names, [
      'browser_status',
      'browser_open',
      'browser_snapshot',
      'browser_scroll',
      'browser_wait',
      'browser_close',
    ])

    const listed = await handleBrowserMcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    })
    assert.ok(listed?.result)
    assert.deepEqual(
      (listed.result as { tools: Array<{ name: string }> }).tools.map(
        tool => tool.name,
      ),
      names,
    )
  })

  it('blocks arbitrary code, form interaction, other tabs, and unsafe URLs', async () => {
    for (const name of [
      'execute',
      'browser_eval',
      'browser_click',
      'browser_fill',
    ]) {
      const response = await handleBrowserMcpRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: {} },
      })
      assert.equal(response?.result && 'isError' in response.result, true)
    }

    const url = await handleBrowserMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'browser_open',
        arguments: { url: 'javascript:alert(1)' },
      },
    })
    assert.match(JSON.stringify(url), /HTTP\(S\)|destructive/u)

    const tab = await handleBrowserMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'browser_snapshot', arguments: { tab: 1 } },
    })
    assert.match(JSON.stringify(tab), /not opened by this connector/u)
  })
})
