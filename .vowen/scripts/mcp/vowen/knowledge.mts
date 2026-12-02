import { readFileSync } from 'node:fs'
import {
  formatCredentials,
  readAllCredentials,
} from '../../lib/auth-status.mts'
import {
  VOWEN_FILES_MANIFEST_REL,
  looseTrackedPaths,
  ownerOfPath,
  readFileOwnershipMap,
  segmentedDirs,
} from '../../fs/file-ownership.mts'
import {
  buildLedgerReport,
  formatLedgerReport,
} from '../../spend/ledger-report.mts'
import { REPO_ROOT } from '../../paths.mts'
import { recommendMcpToolResult } from '../recommendations.mts'
import { externalToolIntegrityGuide } from './integrity.mts'
import { hookBypassGuidance } from './hook-bypass.mts'
import type { McpToolResult } from '../protocol.mts'
import type { VowenScriptRunner } from './util.mts'

/**
 * Answer an ownership question from the generated per-path map.
 *
 * Read at call time rather than baked in: the manifest regenerates whenever a
 * sync entry moves, and a constant snapshotted at build time would answer
 * from a stale tree. Absence of the manifest is reported, never treated as an
 * empty map, so a member checkout says "cannot answer here" instead of
 * claiming every path is unowned.
 */
function fileOwnershipResult(
  query: string,
  filePath?: string | undefined,
): McpToolResult {
  const map = readFileOwnershipMap(REPO_ROOT, readFileSync)
  if (!map) {
    return {
      content: [
        {
          type: 'text',
          text:
            `No ownership map at ${VOWEN_FILES_MANIFEST_REL}. ` +
            'It is generated in the vowen; a member checkout has none.',
        },
      ],
      isError: true,
    }
  }
  if (query === 'segmented_dirs') {
    return {
      content: [{ type: 'text', text: segmentedDirs(map).join('\n') }],
    }
  }
  if (query === 'loose_files') {
    const loose = looseTrackedPaths(map)
    return {
      content: [
        {
          type: 'text',
          text: loose.length
            ? loose.join('\n')
            : 'No tracked file sits loose in a segmented directory.',
        },
      ],
    }
  }
  if (!filePath) {
    return {
      content: [{ type: 'text', text: 'The "owner" query needs a path.' }],
      isError: true,
    }
  }
  const entry = ownerOfPath(map, filePath)
  return {
    content: [
      {
        type: 'text',
        text: entry
          ? `${filePath}: owner=${entry.owner ?? 'unset'} tracked=${entry.tracked === true}`
          : `${filePath}: not in the ownership map`,
      },
    ],
  }
}

export async function runRepoKnowledgeTool(
  name: string,
  args: Record<string, unknown>,
  runScript: VowenScriptRunner,
): Promise<McpToolResult | undefined> {
  switch (name) {
    case 'recommend_mcp': {
      return recommendMcpToolResult(args)
    }

    case 'hook_bypass': {
      return hookBypassGuidance(args)
    }

    case 'external_tool_integrity': {
      return externalToolIntegrityGuide(args)
    }

    case 'fix_mermaid_diagrams': {
      const file = args['file'] as string
      const scriptArgs = args['check'] ? ['--check', file] : [file]
      return await runScript(
        'scripts/repo/gen/mermaid-github-safe.mts',
        scriptArgs,
      )
    }

    case 'spend_usage': {
      const report = await buildLedgerReport({
        harness:
          args['harness'] === 'claude' ||
          args['harness'] === 'codex' ||
          args['harness'] === 'unknown'
            ? args['harness']
            : undefined,
        windowDays:
          typeof args['windowDays'] === 'number' ? args['windowDays'] : 30,
      })
      return { content: [{ type: 'text', text: formatLedgerReport(report) }] }
    }

    case 'auth_status': {
      const statuses = await readAllCredentials()
      return {
        content: [{ type: 'text', text: formatCredentials(statuses) }],
        // Absent/unknown are not failures: only a service-issued rejection is.
        isError: statuses.some(s => s.state === 'dead'),
      }
    }

    case 'file_ownership': {
      return fileOwnershipResult(
        (args['query'] as string) ?? 'owner',
        args['path'] as string | undefined,
      )
    }

    default:
      return undefined
  }
}
