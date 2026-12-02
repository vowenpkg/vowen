import { existsSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from '../../paths.mts'

import type { McpToolResult } from '../protocol.mts'

export const INTEGRITY_TOOL = {
  annotations: { readOnlyHint: true },
  description:
    'Find the vowen scripts that add external tools, discover release assets, compute SHA-512/SRI hashes, verify integrity, and refresh pins. Use this guide before writing download or hashing code. Returns commands without running them.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      action: {
        type: 'string',
        enum: ['add', 'verify', 'refresh'],
        description: 'Return one operation. Omit to list all three.',
      },
    },
    additionalProperties: false,
  },
  name: 'external_tool_integrity',
}

export function externalToolIntegrityGuide(
  args: Record<string, unknown>,
): McpToolResult {
  const action = args['action']
  if (
    action !== undefined &&
    action !== 'add' &&
    action !== 'verify' &&
    action !== 'refresh'
  ) {
    return {
      content: [
        {
          type: 'text',
          text: 'Invalid integrity action. Where: external_tool_integrity. Saw an unsupported action; wanted add, verify, or refresh. Fix: use a listed action or omit it.',
        },
      ],
      isError: true,
    }
  }
  const canonicalManifest = '.vowen/scripts/setup/external-tools.json'
  const manifestWritable = existsSync(path.join(REPO_ROOT, canonicalManifest))
  const manifest = manifestWritable
    ? canonicalManifest
    : '.vowen/scripts/setup/external-tools.json'
  // oxlint-disable-next-line vowen/prefer-undefined-over-null -- MCP contract
  const unavailableRefreshCommand = null
  const operations = [
    {
      action: 'add',
      script: '.vowen/scripts/external-tools/add.mts',
      command: `node .vowen/scripts/external-tools/add.mts <name> --repo <owner/repo> --version <version> --tag <tag> --auto-platform --target ${manifest}`,
      instructions: [
        'Discovers release assets, downloads them, and computes SHA-512 integrity values automatically.',
        manifestWritable
          ? 'Preview the entry first. Append --apply to write the canonical template entry. Then dogfood and sync the change.'
          : 'Preview only in this member checkout. Write the entry in the Vowen canonical template, then dogfood and sync the change.',
        'Resolve ambiguous assets with repeatable --platform <key>=<asset> flags.',
        'Choose a release that has passed the vowen seven-day soak.',
      ],
    },
    {
      action: 'verify',
      script: '.vowen/scripts/external-tools/verify.mts',
      command: `node .vowen/scripts/external-tools/verify.mts --target ${manifest}`,
      instructions: [
        'Downloads every gh-asset platform in the selected manifest and compares its hash with the recorded integrity.',
        'Reports mismatches without changing the manifest. The target selects a manifest, not an individual tool.',
      ],
    },
    {
      action: 'refresh',
      script: '.vowen/scripts/external-tools/refresh.mts',
      command: manifestWritable
        ? `pnpm run integrity-refresh --tools-file ${manifest}`
        : unavailableRefreshCommand,
      instructions: [
        'Rechecks publisher checksums for pins with provenance and reports newer versions. String-only pins require verify.',
        manifestWritable
          ? 'The refresh updates verified dates. Add --no-commit to retain changes for review. Then dogfood and sync the change.'
          : 'Run refresh in Vowen against the canonical template. Then dogfood and sync the change. This member manifest is read-only.',
        'Refresh does not select or install newer versions.',
      ],
    },
  ]
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          workingDirectory: REPO_ROOT,
          manifest,
          manifestWritable,
          operations:
            action === undefined
              ? operations
              : operations.filter(operation => operation.action === action),
        }),
      },
    ],
  }
}
