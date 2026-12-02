import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  filterAgentBrowserInitializeResponse,
  filterAgentBrowserToolList,
  prepareAgentBrowserRequest,
} from '../../../.vowen/scripts/mcp/agent-browser/run.mts'

describe('agent-browser MCP read-only facade', () => {
  it('publishes only read tools and removes write-capable arguments', () => {
    const source = {
      jsonrpc: '2.0',
      id: 1,
      result: {
        tools: [
          {
            name: 'agent_browser_open',
            inputSchema: {
              properties: {
                capture: { type: 'boolean' },
                extraArgs: { type: 'array' },
                url: { type: 'string' },
              },
              required: ['url'],
            },
          },
          {
            name: 'agent_browser_flow_list',
            inputSchema: { properties: { origin: { type: 'string' } } },
          },
          { name: 'agent_browser_click', inputSchema: {} },
          { name: 'agent_browser_flow_save', inputSchema: {} },
        ],
      },
    }

    const filtered = filterAgentBrowserToolList(source) as {
      result: {
        tools: Array<{
          inputSchema: { properties: Record<string, unknown> }
          name: string
        }>
      }
    }

    assert.deepEqual(
      filtered.result.tools.map(tool => tool.name),
      ['agent_browser_open', 'agent_browser_flow_list'],
    )
    assert.deepEqual(
      Object.keys(filtered.result.tools[0]!.inputSchema.properties),
      ['url'],
    )
    assert.deepEqual(
      Object.keys(filtered.result.tools[1]!.inputSchema.properties),
      ['origin'],
    )
    assert.equal(source.result.tools.length, 4)
  })

  it('allows flow discovery and rejects replay or connector writes', () => {
    const list = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { arguments: {}, name: 'agent_browser_flow_list' },
    })
    assert.equal(list.forward, true)

    const replay = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { arguments: { name: 'crates' }, name: 'agent_browser_flow_run' },
    })
    assert.equal(replay.forward, false)
    assert.match(JSON.stringify(replay.response), /not exposed/u)

    const click = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        arguments: { selector: 'button' },
        name: 'agent_browser_click',
      },
    })
    assert.equal(click.forward, false)
    assert.match(JSON.stringify(click.response), /not exposed/u)

    const flowSave = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        arguments: { name: 'crates' },
        name: 'agent_browser_flow_save',
      },
    })
    assert.equal(flowSave.forward, false)
  })

  it('rejects non-HTTP URLs and browser-session overrides', () => {
    const dataUrl = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        arguments: { url: 'data:text/html,<script>alert(1)</script>' },
        name: 'agent_browser_open',
      },
    })
    assert.equal(dataUrl.forward, false)
    assert.match(JSON.stringify(dataUrl.response), /only HTTP and HTTPS/u)

    const otherSession = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        arguments: { session: 'another-profile', url: 'https://example.com' },
        name: 'agent_browser_open',
      },
    })
    assert.equal(otherSession.forward, false)
    assert.match(
      JSON.stringify(otherSession.response),
      /session is not allowed/u,
    )
  })

  it('rejects filesystem output and destructive navigation paths', () => {
    const screenshot = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        arguments: { path: '/tmp/browser.png' },
        name: 'agent_browser_screenshot',
      },
    })
    assert.equal(screenshot.forward, false)

    const destructive = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        arguments: { url: 'https://example.com/account/delete' },
        name: 'agent_browser_open',
      },
    })
    assert.equal(destructive.forward, false)
    assert.match(JSON.stringify(destructive.response), /destructive path/u)
  })

  it('replaces upstream instructions with the local read-only rules', () => {
    const initialized = filterAgentBrowserInitializeResponse({
      id: 1,
      jsonrpc: '2.0',
      result: { instructions: 'Use click and flow save.' },
    }) as { result: { instructions: string } }

    assert.match(initialized.result.instructions, /read-only/u)
    assert.match(initialized.result.instructions, /local CLI/u)
    assert.doesNotMatch(initialized.result.instructions, /Use click/u)
  })
})
