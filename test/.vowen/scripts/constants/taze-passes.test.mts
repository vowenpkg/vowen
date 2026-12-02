import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'
import {
  requireUpdateCategory,
  TAZE_PASS_JAVASCRIPT_BUILD_ARGS,
  TAZE_PASS_MCP_ARGS,
  TAZE_PASS_THIRD_PARTY_ARGS,
  TAZE_PASS_VOWEN_ARGS,
} from '../../../../.vowen/scripts/constants/taze-passes.mts'
import {
  UPDATE_PINNED_TOOLCHAIN,
  VOWEN_PACKAGE_PATTERNS,
} from '../../../../.vowen/scripts/constants/vowen-scopes.mts'
import { UPDATE_CATEGORIES } from '../../../../.vowen/scripts/update/categories.mts'

const TAZE_PASSES_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/constants/taze-passes.mts',
    import.meta.url,
  ),
)

function optionValue(args: readonly string[], flag: string): string {
  const index = args.indexOf(flag)
  assert.notEqual(index, -1, `Expected flag ${flag} in ${args.join(' ')}`)
  return args[index + 1]!
}

function importTazePassesWithCategories(
  categories: ReadonlyArray<Record<string, unknown>>,
) {
  const hookSource = `
    import { registerHooks } from 'node:module'
    registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith('/.vowen/scripts/update/categories.mts')) {
          return {
            format: 'module',
            shortCircuit: true,
            source: 'export const UPDATE_CATEGORIES = ' + ${JSON.stringify(JSON.stringify(categories))},
          }
        }
        return nextLoad(url, context)
      },
    })
  `
  const importUrl = `data:text/javascript;base64,${Buffer.from(hookSource).toString('base64')}`
  return spawnSync(
    process.execPath,
    ['--import', importUrl, TAZE_PASSES_PATH],
    { encoding: 'utf8' },
  )
}

test('taze pass argument lists encode soak windows, includes, excludes, and safety flags', () => {
  const mcpCategory = UPDATE_CATEGORIES.find(c => c.id === 'mcp-tooling')
  const jsBuildCategory = UPDATE_CATEGORIES.find(
    c => c.id === 'javascript-build',
  )
  assert.ok(mcpCategory)
  assert.ok(jsBuildCategory)

  // Pass 1: third-party deps
  assert.equal(
    optionValue(TAZE_PASS_THIRD_PARTY_ARGS, '--maturity-period'),
    String(SOAK_DAYS),
  )
  assert.equal(
    optionValue(TAZE_PASS_THIRD_PARTY_ARGS, '--exclude'),
    [
      ...VOWEN_PACKAGE_PATTERNS,
      ...UPDATE_PINNED_TOOLCHAIN,
      ...mcpCategory.targets,
    ].join(','),
  )
  assert.equal(
    optionValue(TAZE_PASS_THIRD_PARTY_ARGS, '--request-timeout'),
    '30000',
  )

  // Pass 2: javascript-build
  assert.equal(
    optionValue(TAZE_PASS_JAVASCRIPT_BUILD_ARGS, '--maturity-period'),
    String(jsBuildCategory.soakDays),
  )
  assert.equal(
    optionValue(TAZE_PASS_JAVASCRIPT_BUILD_ARGS, '--include'),
    jsBuildCategory.targets.join(','),
  )
  assert.equal(
    optionValue(TAZE_PASS_JAVASCRIPT_BUILD_ARGS, '--exclude'),
    VOWEN_PACKAGE_PATTERNS.join(','),
  )

  // Pass 3: mcp-tooling
  assert.equal(
    optionValue(TAZE_PASS_MCP_ARGS, '--maturity-period'),
    String(mcpCategory.soakDays),
  )
  assert.equal(
    optionValue(TAZE_PASS_MCP_ARGS, '--include'),
    mcpCategory.targets.join(','),
  )
  assert.equal(
    optionValue(TAZE_PASS_MCP_ARGS, '--exclude'),
    VOWEN_PACKAGE_PATTERNS.join(','),
  )

  // Pass 4: Vowen first-party
  assert.equal(
    optionValue(TAZE_PASS_VOWEN_ARGS, '--include'),
    VOWEN_PACKAGE_PATTERNS.join(','),
  )
  assert.equal(optionValue(TAZE_PASS_VOWEN_ARGS, '--maturity-period'), '0')

  for (const args of [
    TAZE_PASS_THIRD_PARTY_ARGS,
    TAZE_PASS_JAVASCRIPT_BUILD_ARGS,
    TAZE_PASS_MCP_ARGS,
    TAZE_PASS_VOWEN_ARGS,
  ]) {
    assert.ok(args.includes('--include-locked'))
    assert.ok(args.includes('--no-github-actions'))
    assert.ok(args.includes('--no-node-version'))
    assert.ok(args.includes('--write'))
  }
})

test('requireUpdateCategory returns matching category and throws when missing', () => {
  const found = requireUpdateCategory(
    UPDATE_CATEGORIES,
    'mcp-tooling',
    'missing',
  )
  assert.equal(found.id, 'mcp-tooling')

  assert.throws(
    () =>
      requireUpdateCategory(
        [],
        'mcp-tooling',
        'The MCP tooling update category is missing.',
      ),
    /The MCP tooling update category is missing\./,
  )
})

test('throws clear errors at module evaluation if required update categories are missing', () => {
  const missingMcp = importTazePassesWithCategories([])
  assert.notEqual(missingMcp.status, 0)
  assert.match(
    missingMcp.stderr,
    /The MCP tooling update category is missing\./,
  )

  const missingJsBuild = importTazePassesWithCategories([
    {
      id: 'mcp-tooling',
      label: 'MCP tooling',
      source: 'test',
      soakDays: 1,
      targets: ['@modelcontextprotocol/sdk'],
    },
  ])
  assert.notEqual(missingJsBuild.status, 0)
  assert.match(
    missingJsBuild.stderr,
    /The JavaScript build update category is missing\./,
  )
})
