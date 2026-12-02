import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  errorMatches,
  fixtureFilename,
  resolveOxlintBinary,
} from '../../../../../.config/oxlint-plugin/lib/rule/oxlint-runner.mts'
import {
  groupDiagnosticsByFixture,
  sleepSync,
} from '../../../../../.config/oxlint-plugin/lib/rule/tester.mts'

import type {
  InvalidTestCase,
  OxlintDiagnostic,
  RunOpts,
  ValidTestCase,
} from '../../../../../.config/oxlint-plugin/lib/rule/tester.mts'

export type { InvalidTestCase, RunOpts, ValidTestCase }

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)

export interface ExtendedRunOpts extends RunOpts {
  readonly nodeImports?: readonly string[] | undefined
}

function diagnosticMatchesRule(
  diagnostic: OxlintDiagnostic,
  ruleName: string,
): boolean {
  const code = (diagnostic as OxlintDiagnostic & { code?: string | undefined })
    .code
  return (
    diagnostic.ruleId?.endsWith(`/${ruleName}`) === true ||
    diagnostic.ruleId === `vowen/${ruleName}` ||
    diagnostic.ruleId === ruleName ||
    code === `socket(${ruleName})` ||
    (typeof code === 'string' && code.endsWith(`(${ruleName})`))
  )
}

function parseDiagnostics(
  stdout: string,
  ruleName: string,
): OxlintDiagnostic[] {
  const trimmed = stdout.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as
        | { diagnostics?: OxlintDiagnostic[] | undefined }
        | Array<{ diagnostics?: OxlintDiagnostic[] | undefined }>
      const blocks = Array.isArray(parsed) ? parsed : [parsed]
      const out: OxlintDiagnostic[] = []
      for (const block of blocks) {
        for (const diag of block.diagnostics ?? []) {
          if (diagnosticMatchesRule(diag, ruleName)) {
            out.push(diag)
          }
        }
      }
      return out
    } catch {
      // Fall through to line-delimited fallback.
    }
  }
  const out: OxlintDiagnostic[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('{')) {
      continue
    }
    try {
      const diag = JSON.parse(t) as OxlintDiagnostic
      if (diagnosticMatchesRule(diag, ruleName)) {
        out.push(diag)
      }
    } catch {
      // Skip non-JSON lines.
    }
  }
  return out
}

function spawnSingleRuleOxlint(
  oxlintBin: string,
  cliArgs: string[],
  nodeImports?: readonly string[] | undefined,
): ReturnType<typeof spawnSync> {
  const isNativeExe = oxlintBin.endsWith('.exe')
  const importArgs =
    !isNativeExe && nodeImports
      ? nodeImports.flatMap(mod => ['--import', mod])
      : []
  const cmd = isNativeExe ? oxlintBin : process.execPath
  const args = isNativeExe ? cliArgs : [...importArgs, oxlintBin, ...cliArgs]
  let r = spawnSync(cmd, args, {
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const backoffMs of [250, 1000]) {
    if (!r.error && !r.signal && String(r.stdout || '').trim() !== '') {
      break
    }
    sleepSync(backoffMs)
    r = spawnSync(cmd, args, {
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }
  return r
}

function runSingleRuleOxlintFiles(args: {
  oxlintBin: string
  fixturePaths: readonly string[]
  configPath: string
  ruleName: string
  fix: boolean
  nodeImports?: readonly string[] | undefined
}): OxlintDiagnostic[] {
  const cliArgs = ['--config', args.configPath, '-f', 'json']
  if (args.fix) {
    cliArgs.push('--fix')
  }
  cliArgs.push(...args.fixturePaths)
  const r = spawnSingleRuleOxlint(args.oxlintBin, cliArgs, args.nodeImports)
  const stdout = String(r.stdout || '')
  const trimmed = stdout.trim()
  if (r.error || r.signal || trimmed === '') {
    throw new Error(
      `oxlint child failed for rule '${args.ruleName}'. stderr: ${String(
        r.stderr || '',
      )
        .trim()
        .slice(0, 400)}`,
    )
  }
  if (trimmed.startsWith('Failed to parse oxlint configuration file')) {
    throw new Error(
      `oxlint failed to load plugin for '${args.ruleName}': ${trimmed}`,
    )
  }
  return parseDiagnostics(stdout, args.ruleName)
}

function writeFixture(
  fixturePath: string,
  code: string,
  tc?: ValidTestCase | undefined,
): void {
  mkdirSync(path.dirname(fixturePath), { recursive: true })
  writeFileSync(fixturePath, code)
  if (tc?.packageJson) {
    writeFileSync(
      path.join(path.dirname(fixturePath), 'package.json'),
      `${JSON.stringify(tc.packageJson, null, 2)}\n`,
    )
  }
  if (tc?.files) {
    for (const rel of Object.keys(tc.files)) {
      const abs = path.join(path.dirname(fixturePath), rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, tc.files[rel]!)
    }
  }
}

function caseLabel(tc: ValidTestCase): string {
  return tc.name ? `'${tc.name}'` : ''
}

function assertValidCases(
  ruleName: string,
  validCases: ReadonlyArray<{ fixturePath: string; testCase: ValidTestCase }>,
  diagnosticsByFixture: Map<string, OxlintDiagnostic[]>,
): void {
  for (const { fixturePath, testCase: tc } of validCases) {
    const diagnostics = diagnosticsByFixture.get(fixturePath)!
    if (diagnostics.length > 0) {
      throw new Error(
        `[${ruleName}] valid case ${caseLabel(tc)} unexpectedly produced ${diagnostics.length} finding(s): ${JSON.stringify(diagnostics)}`,
      )
    }
  }
}

function assertInvalidCases(
  ruleName: string,
  invalidCases: ReadonlyArray<{
    fixturePath: string
    testCase: InvalidTestCase
  }>,
  diagnosticsByFixture: Map<string, OxlintDiagnostic[]>,
): void {
  for (const { fixturePath, testCase: tc } of invalidCases) {
    const diagnostics = diagnosticsByFixture.get(fixturePath)!
    if (diagnostics.length !== tc.errors.length) {
      throw new Error(
        `[${ruleName}] invalid case ${caseLabel(tc)} expected ${tc.errors.length} finding(s), got ${diagnostics.length}: ${JSON.stringify(diagnostics)}`,
      )
    }
    for (let i = 0; i < tc.errors.length; i += 1) {
      const spec = tc.errors[i]!
      const diag = diagnostics[i]!
      if (!errorMatches(spec, diag)) {
        throw new Error(
          `[${ruleName}] invalid case ${caseLabel(tc)} error #${i} mismatch — expected ${JSON.stringify(spec)}, got ${JSON.stringify(diag)}`,
        )
      }
    }
  }
}

function assertFixCases(
  ruleName: string,
  oxlintBin: string,
  configPath: string,
  invalidCases: ReadonlyArray<{
    fixturePath: string
    testCase: InvalidTestCase
  }>,
  nodeImports?: readonly string[] | undefined,
): void {
  const fixCases = invalidCases.filter(
    p => typeof p.testCase.output === 'string',
  )
  if (fixCases.length === 0) {
    return
  }
  runSingleRuleOxlintFiles({
    oxlintBin,
    fixturePaths: fixCases.map(p => p.fixturePath),
    configPath,
    ruleName,
    fix: true,
    nodeImports,
  })
  for (const { fixturePath, testCase: tc } of fixCases) {
    const output = readFileSync(fixturePath, 'utf8')
    if (output !== tc.output) {
      throw new Error(
        `[${ruleName}] autofix mismatch for ${tc.name ? `'${tc.name}'` : 'case'}:\n  expected: ${JSON.stringify(tc.output)}\n  got:      ${JSON.stringify(output)}`,
      )
    }
  }
}

export class RuleTester {
  run(ruleName: string, _rule: unknown, config: ExtendedRunOpts): void {
    const oxlintBin = resolveOxlintBinary()
    if (!oxlintBin) {
      return
    }
    const tmpdir = mkdtempSync(
      path.join(os.tmpdir(), `oxlint-test-${ruleName}-`),
    )
    try {
      const rulePath = path.join(
        REPO_ROOT,
        '.config',
        'oxlint-plugin',
        'vowen',
        ruleName,
        'index.mts',
      )
      const pluginPath = path.join(tmpdir, 'plugin.mts')
      writeFileSync(
        pluginPath,
        `import rule from ${JSON.stringify(rulePath)}\nexport default {\n  meta: { name: 'vowen' },\n  rules: { ${JSON.stringify(ruleName)}: rule },\n}\n`,
      )
      const configPath = path.join(tmpdir, '.oxlintrc.json')
      writeFileSync(
        configPath,
        JSON.stringify(
          {
            categories: { correctness: 'off' },
            jsPlugins: [pluginPath],
            rules: {
              [`vowen/${ruleName}`]:
                config.ruleOptions === undefined
                  ? 'error'
                  : ['error', config.ruleOptions],
            },
          },
          null,
          2,
        ),
      )

      const prepareCases = <Case extends ValidTestCase>(
        kind: 'invalid' | 'valid',
        cases: readonly Case[],
      ): Array<{ fixturePath: string; testCase: Case }> =>
        cases.map((testCase, index) => {
          const fixturePath = path.join(
            tmpdir,
            'cases',
            `${kind}-${index}`,
            fixtureFilename(testCase),
          )
          writeFixture(fixturePath, testCase.code, testCase)
          return { fixturePath, testCase }
        })

      const validCases = prepareCases('valid', config.valid)
      const invalidCases = prepareCases('invalid', config.invalid)
      const fixturePaths = [...validCases, ...invalidCases].map(
        p => p.fixturePath,
      )
      if (fixturePaths.length === 0) {
        return
      }

      const diagnosticsByFixture = groupDiagnosticsByFixture(
        fixturePaths,
        runSingleRuleOxlintFiles({
          oxlintBin,
          fixturePaths,
          configPath,
          ruleName,
          fix: false,
          nodeImports: config.nodeImports,
        }),
      )

      assertValidCases(ruleName, validCases, diagnosticsByFixture)
      assertInvalidCases(ruleName, invalidCases, diagnosticsByFixture)
      assertFixCases(
        ruleName,
        oxlintBin,
        configPath,
        invalidCases,
        config.nodeImports,
      )
    } finally {
      rmSync(tmpdir, { recursive: true, force: true })
    }
  }
}
