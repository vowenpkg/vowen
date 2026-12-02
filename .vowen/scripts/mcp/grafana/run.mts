import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { createMcpRequestHandler } from '../protocol.mts'
import { serveMcpStdio, writeMcpStdioResponse } from '../stdio.mts'
import { callGrafanaTool } from './client.mts'
import { GRAFANA_TOOLS } from './tools.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

export const handleGrafanaRequest = createMcpRequestHandler(
  { name: 'vowen-grafana', version: '1.0.0' },
  GRAFANA_TOOLS,
  (name, args, context) => callGrafanaTool(name, args, { context }),
)

export async function runGrafanaMcp(): Promise<void> {
  if (getScriptArgs().length) {
    throw new Error(
      'Grafana MCP accepts only --json for its protocol stream. Configure Grafana through environment variables.',
    )
  }
  await serveMcpStdio(
    process.stdin,
    handleGrafanaRequest,
    writeMcpStdioResponse,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'serves read-only Grafana dashboard, Prometheus and Tempo tools over stdio MCP',
  help: 'Usage: node .vowen/scripts/mcp/grafana/run.mts [--json]\nSet GRAFANA_URL and GRAFANA_TOKEN. GRAFANA_ORG_ID is optional. See docs/vowen/development/grafana-mcp.md.',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runGrafanaMcp, SCRIPT_META)
}
