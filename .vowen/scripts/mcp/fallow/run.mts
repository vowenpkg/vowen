import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { runBoundedMcpCommand } from '../command-process.mts'
import { createMcpRequestHandler } from '../protocol.mts'
import { serveMcpStdio, writeMcpStdioResponse } from '../stdio.mts'
import { FALLOW_TOOLS } from './tools.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { McpRequestContext, McpToolResult } from '../protocol.mts'

export function fallowMcpArguments(
  name: string,
  args: Record<string, unknown>,
): string[] {
  if (
    Object.keys(args).length ||
    (name !== 'analyze' && name !== 'find_duplicates')
  ) {
    throw new Error(
      'Fallow MCP accepts analyze or find_duplicates without options. Project scope and configuration come from the shared CLI runner.',
    )
  }
  return [name === 'analyze' ? 'deadcode' : 'duplication', '--json']
}

export function formatFallowMcpResult(stdout: string, status: number) {
  let result: unknown
  try {
    result = JSON.parse(stdout)
  } catch {
    return {
      __proto__: null,
      content: [
        {
          type: 'text' as const,
          text: 'Fallow returned invalid JSON. Run the corresponding check command to inspect diagnostics.',
        },
      ],
      isError: true,
    }
  }
  const valid =
    result !== null &&
    typeof result === 'object' &&
    'exitCode' in result &&
    result.exitCode === status &&
    'data' in result &&
    result.data !== null &&
    typeof result.data === 'object' &&
    'report' in result.data
  return {
    __proto__: null,
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    isError: !valid || (status !== 0 && status !== 1),
  }
}

async function runFallowMcpTool(
  name: string,
  args: Record<string, unknown>,
  context?: McpRequestContext | undefined,
): Promise<McpToolResult> {
  context?.signal.throwIfAborted()
  const argv = fallowMcpArguments(name, args)
  const result = await runBoundedMcpCommand(
    process.execPath,
    [path.join(REPO_ROOT, '.vowen/scripts/analysis/fallow.mts'), ...argv],
    {
      cwd: REPO_ROOT,
      maxBuffer: 16 * 1024 * 1024,
      signal: context?.signal,
      timeout: 150_000,
    },
  )
  return formatFallowMcpResult(result.stdout, result.code)
}

export const handleFallowRequest = createMcpRequestHandler(
  { name: 'fallow', version: '1.0.0' },
  FALLOW_TOOLS,
  runFallowMcpTool,
)

export async function runFallowMcp(): Promise<void> {
  if (getScriptArgs().length) {
    throw new Error(
      'Fallow MCP accepts only --json for its native protocol stream.',
    )
  }
  await serveMcpStdio(process.stdin, handleFallowRequest, writeMcpStdioResponse)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'serves configured deterministic Fallow checks over stdio MCP',
  help: 'Usage: node .vowen/scripts/mcp/fallow/run.mts [--json]\nTools: analyze, find_duplicates. Both use the shared CLI configuration and job admission.',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(runFallowMcp, SCRIPT_META)
}
