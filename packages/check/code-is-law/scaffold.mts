#!/usr/bin/env node
/**
 * @file Zero-friction `.mts` script scaffolder: generates a typed CLI script
 *   under `scripts/` wired to `runMain()` + `ScriptMeta` plus a matching
 *   Vitest unit test under `test/unit/`.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { REPO_ROOT } from './runtime.mts'
import { isMainModule } from './runtime.mts'
import { runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { readFlagValue, toPosix } from './shared.mts'

export interface ScaffoldOptions {
  name: string
  describe: string
  heavyJob?: ScriptMeta['heavyJob']
  withTest?: boolean
  testRunner?: 'node' | 'vitest'
  dryRun?: boolean
  force?: boolean
}

export interface ScaffoldPlan {
  scriptPath: string
  testPath?: string
  scriptContent: string
  testContent?: string
}

export function normalizeScriptName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/^scripts\//u, '')
    .replace(/\.mts$/u, '')
    .replace(/^\/+/u, '')
  if (
    !cleaned ||
    cleaned.includes('..') ||
    !/^[a-z0-9][a-z0-9/_-]*$/u.test(cleaned)
  ) {
    throw new Error(
      `Invalid script name "${rawName}". Use lowercase path segments like "audit/check-links".`,
    )
  }
  return cleaned
}

export function buildScaffoldPlan(options: ScaffoldOptions): ScaffoldPlan {
  const normalized = normalizeScriptName(options.name)
  const scriptPath = `scripts/${normalized}.mts`
  const scriptDir = path.posix.dirname(scriptPath)
  const relToProcess = toPosix(
    path.posix.relative(scriptDir, 'scripts/process'),
  )
  const slug = normalized.replace(/\//gu, '-')
  const heavyJobLine = options.heavyJob
    ? `\n  heavyJob: '${options.heavyJob}',`
    : ''
  const escapedDescribe = options.describe.replace(/'/gu, "\\'")

  const scriptContent = [
    '#!/usr/bin/env node',
    `/** @file ${options.describe} */`,
    '',
    "import process from 'node:process'",
    '',
    `import { isMainModule } from '${relToProcess}/is-main-module.mts'`,
    `import { runMain } from '${relToProcess}/main/run.mts'`,
    `import type { ScriptMeta } from '${relToProcess}/main/run.mts'`,
    '',
    'export async function main(args: readonly string[]): Promise<number> {',
    "  if (args.includes('--json')) {",
    `    console.log(JSON.stringify({ ok: true, script: '${scriptPath}' }))`,
    '  }',
    '  return 0',
    '}',
    '',
    'const meta: ScriptMeta = {',
    `  describe: '${escapedDescribe}',${heavyJobLine}`,
    `  help: 'Usage: node ${scriptPath} [--json]',`,
    "  json: 'native',",
    '}',
    '',
    '/* c8 ignore next -- importing a CLI module must not launch the command */',
    'if (isMainModule(import.meta.url)) {',
    '  runMain(main, meta)',
    '}',
    '',
  ].join('\n')

  if (options.withTest === false) {
    return { scriptPath, scriptContent }
  }

  const testPath = `test/unit/${slug}.test.mts`
  const testContent =
    options.testRunner === 'vitest'
      ? [
          "import { describe, expect, it } from 'vitest'",
          `import { main } from '../../${scriptPath}'`,
          '',
          `describe('${scriptPath}', () => {`,
          "  it('exits cleanly with default arguments', async () => {",
          '    await expect(main([])).resolves.toBe(0)',
          '  })',
          '})',
          '',
        ].join('\n')
      : [
          "import assert from 'node:assert/strict'",
          "import { test } from 'node:test'",
          `import { main } from '../../${scriptPath}'`,
          '',
          `test('${scriptPath} exits cleanly with default arguments', async () => {`,
          '  assert.equal(await main([]), 0)',
          '})',
          '',
        ].join('\n')

  return { scriptPath, testPath, scriptContent, testContent }
}

export function applyScaffoldPlan(
  rootDir: string,
  plan: ScaffoldPlan,
  options: { dryRun?: boolean; force?: boolean } = {},
): string[] {
  const targets: Array<{ relPath: string; content: string }> = [
    { relPath: plan.scriptPath, content: plan.scriptContent },
  ]
  if (plan.testPath && plan.testContent) {
    targets.push({ relPath: plan.testPath, content: plan.testContent })
  }

  for (const target of targets) {
    const absPath = path.resolve(rootDir, target.relPath)
    if (!options.force && existsSync(absPath)) {
      throw new Error(
        `Refusing to overwrite existing file: ${target.relPath} (pass --force to overwrite)`,
      )
    }
  }

  if (!options.dryRun) {
    for (const target of targets) {
      const absPath = path.resolve(rootDir, target.relPath)
      mkdirSync(path.dirname(absPath), { recursive: true })
      writeFileSync(absPath, target.content, 'utf8')
    }
  }

  return targets.map(target => target.relPath)
}

export function runScaffoldCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const positional = args.filter(
    (arg, index) =>
      !arg.startsWith('-') &&
      args[index - 1] !== '--describe' &&
      args[index - 1] !== '--heavy-job',
  )
  const name = positional[0]
  if (!name) {
    console.error(
      'Usage: node scripts/code-is-law/scaffold.mts <name> --describe "<summary>"',
    )
    return 2
  }
  const describeText =
    readFlagValue(args, '--describe') ?? `Run ${normalizeScriptName(name)} task`
  const heavyJob = readFlagValue(args, '--heavy-job') as
    | ScriptMeta['heavyJob']
    | undefined
  const dryRun = args.includes('--dry-run')
  const plan = buildScaffoldPlan({
    name,
    describe: describeText,
    heavyJob,
    withTest: !args.includes('--no-test'),
    dryRun,
    force: args.includes('--force'),
  })
  const created = applyScaffoldPlan(rootDir, plan, {
    dryRun,
    force: args.includes('--force'),
  })

  if (args.includes('--json')) {
    console.log(JSON.stringify({ ok: true, dryRun, files: created }, null, 2))
  } else {
    const verb = dryRun ? 'Would create' : 'Created'
    for (const file of created) {
      console.log(`${verb} ${file}`)
    }
    if (!dryRun) {
      console.log(
        'Refresh script catalog with: node scripts/code-is-law/catalog.mts --write',
      )
    }
  }
  return 0
}

const meta: ScriptMeta = {
  describe:
    'Scaffold a typed .mts script under scripts/ with a matching Vitest unit test',
  help: 'Usage: node scripts/code-is-law/scaffold.mts <name> [--describe "<summary>"] [--heavy-job test|build|coverage|type|benchmark] [--no-test] [--dry-run] [--force] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  runMain(runScaffoldCli, meta)
}
