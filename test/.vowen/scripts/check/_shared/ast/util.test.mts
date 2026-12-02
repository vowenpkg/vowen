import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { parseSync as realParseSync } from 'rolldown/utils'

const MOCK_PARSE_KEY = Symbol.for('vowen.test.astUtilMockParseSync')
const REAL_PARSE_KEY = Symbol.for('vowen.test.astUtilRealParseSync')
const globals = globalThis as Record<symbol, unknown>
globals[REAL_PARSE_KEY] = realParseSync

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:rolldown-utils-ast-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const mockKey = Symbol.for('vowen.test.astUtilMockParseSync')
          const realKey = Symbol.for('vowen.test.astUtilRealParseSync')
          export function parseSync(filePath, source) {
            const override = globalThis[mockKey]
            if (typeof override === 'function') {
              return override(filePath, source)
            }
            return globalThis[realKey](filePath, source)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'rolldown/utils' &&
      context.parentURL?.endsWith('/.vowen/scripts/check/_shared/ast/util.mts')
    ) {
      return {
        shortCircuit: true,
        url: 'mock:rolldown-utils-ast-util',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildInvocationMatcher,
  invocationEvidenceHasFlag,
  invocationEvidenceHasInvocation,
  invocationMatcherHasFlag,
  invocationMatcherHasInvocation,
  shellHasInvocation,
  shellInvocationEvidence,
  sourceInvocationEvidence,
} = await import('../../../../../../.vowen/scripts/check/_shared/ast/util.mts')

after(() => {
  delete globals[MOCK_PARSE_KEY]
  delete globals[REAL_PARSE_KEY]
  hooks.deregister()
})

describe('ast invocation utilities', () => {
  it('parses shell invocation evidence across chained commands', () => {
    assert.deepEqual(
      shellInvocationEvidence(
        'git status --short && pnpm test --watch; echo ok',
      ),
      [
        ['git', 'status', '--short'],
        ['pnpm', 'test', '--watch'],
        ['echo', 'ok'],
      ],
    )
    assert.deepEqual(shellInvocationEvidence(''), [])
  })

  it('builds matchers from single-command invocation names only', () => {
    assert.deepEqual(
      buildInvocationMatcher(['git', 'pnpm test', 'echo a && echo b', '']),
      [['git'], ['pnpm', 'test']],
    )
  })

  it('extracts argv and shell invocation evidence from source ASTs', () => {
    const source = `
      import { exec, execSync, spawn, spawnSync, execa, execFile, execFileSync, command, commandSync, run, runCommand, runScript, runSync } from 'runner'
      import cp from 'node:child_process'

      spawn('git', ['status', '--short'])
      spawnSync(\`pnpm\`, [\`lint\`])
      execa(process.execPath, ['scripts/check.mjs', '--fix'])
      execFile(process['execPath'], ['a.mjs'])
      execFileSync(other.execPath, ['a.mjs'])
      command('ls')
      commandSync('pwd', dynamicArgs)
      run('echo', ['a', , 'b'])
      runCommand('echo', ['a', dynamicArg])
      runScript(('node' as string), [('tool.mjs')])
      runSync(dynamicCmd, ['arg'])
      runSync()
      cp.spawn('bun', ['--smol', 'app.ts'])
      cp['execFile']('tsx', ['--watch', 'dev.ts'])
      cp[dynamicMethod]('nope')
      ;(getRunner())('nope')
      exec('git diff --check && npm run build')
      execSync(\`node --import ./hook.mjs script.mjs --strict=true\`)
      exec()
      exec(dynamicShell)
      exec(\`echo \${interpolated}\`)
      cp['exec']('pnpm test')
      spawn?.('cargo', ['test'])
      spawn(obj?.prop, ['--help'])
    `
    const evidence = sourceInvocationEvidence(source)

    assert.deepEqual(evidence, [
      ['git', 'status', '--short'],
      ['pnpm', 'lint'],
      ['node', 'scripts/check.mjs', '--fix'],
      ['ls'],
      ['pwd'],
      ['echo'],
      ['echo'],
      ['node', 'tool.mjs'],
      ['bun', '--smol', 'app.ts'],
      ['tsx', '--watch', 'dev.ts'],
      ['git', 'diff', '--check'],
      ['npm', 'run', 'build'],
      ['node', '--import', './hook.mjs', 'script.mjs', '--strict=true'],
      ['pnpm', 'test'],
      ['cargo', 'test'],
    ])
  })

  it('handles TSTypeAssertion in .ts files and syntax errors gracefully', () => {
    const tsEvidence = sourceInvocationEvidence(
      `spawn(<string>'node', <const>['run.mjs', '--all'])`,
      { filePath: 'sample.ts' },
    )
    assert.deepEqual(tsEvidence, [['node', 'run.mjs', '--all']])
    assert.deepEqual(sourceInvocationEvidence('const x = ('), [])
  })

  it('ignores malformed AST shapes from parser results safely', t => {
    t.after(() => {
      delete globals[MOCK_PARSE_KEY]
    })

    globals[MOCK_PARSE_KEY] = () => ({ errors: [], program: null })
    assert.deepEqual(sourceInvocationEvidence('ignored'), [])

    globals[MOCK_PARSE_KEY] = () => ({
      errors: [],
      program: {
        body: [
          {
            arguments: [{ type: 'Literal', value: 'ls' }],
            callee: null,
            type: 'CallExpression',
          },
          {
            arguments: [{ type: 'Literal', value: 'ls' }],
            callee: {
              object: { name: 'cp', type: 'Identifier' },
              property: null,
              type: 'MemberExpression',
            },
            type: 'CallExpression',
          },
          {
            arguments: [
              {
                expressions: [],
                quasis: [null],
                type: 'TemplateLiteral',
              },
            ],
            callee: { name: 'spawn', type: 'Identifier' },
            type: 'CallExpression',
          },
          {
            arguments: [
              {
                expressions: [],
                quasis: [{ type: 'TemplateElement', value: null }],
                type: 'TemplateLiteral',
              },
            ],
            callee: { name: 'spawn', type: 'Identifier' },
            type: 'CallExpression',
          },
        ],
        type: 'Program',
      },
    })
    assert.deepEqual(sourceInvocationEvidence('ignored'), [])
  })

  it('matches direct invocations, multi-token invocations, and script runners', () => {
    const evidence = [
      ['git', 'status', '--short'],
      ['/usr/local/bin/node', '--no-warnings', 'scripts/check.mjs', '--flag=1'],
      ['node', '--import', './hook.mjs', 'scripts/a.mjs', '--check'],
      ['node', '--import=./hook.mjs', 'scripts/b.mjs'],
      ['node', '-r', './hook.mjs', 'scripts/c.mjs'],
      ['node', '-r./hook.mjs', 'scripts/d.mjs'],
      ['bun', '--', 'scripts/e.ts', '--dry-run'],
      ['node', '-e', 'scripts/e.ts'],
      ['node', '--eval=scripts/e.ts'],
      ['node', '-pscripts/e.ts'],
      ['python', '-u', 'scripts/f.py'],
      ['short'],
    ]

    assert.equal(invocationEvidenceHasInvocation(evidence, ['git']), true)
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['git status']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/check.mjs']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/a.mjs']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/b.mjs']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/c.mjs']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/d.mjs']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/e.ts']),
      true,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['scripts/f.py']),
      false,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['short extra']),
      false,
    )
    assert.equal(
      invocationEvidenceHasInvocation(evidence, ['node scripts/check.mjs']),
      false,
    )
    assert.equal(invocationMatcherHasInvocation(evidence, [[]]), false)
  })

  it('matches flags on invocations via exact token or --flag=value', () => {
    const evidence = [
      ['git', 'commit', '--no-verify'],
      [
        '/usr/bin/node',
        '--experimental-loader',
        './l.mjs',
        'tool.mjs',
        '--mode=fast',
      ],
    ]
    const matcher = buildInvocationMatcher(['git commit', 'tool.mjs'])

    assert.equal(
      invocationMatcherHasFlag(evidence, matcher, '--no-verify'),
      true,
    )
    assert.equal(invocationMatcherHasFlag(evidence, matcher, '--mode'), true)
    assert.equal(
      invocationMatcherHasFlag(evidence, matcher, '--missing'),
      false,
    )
    assert.equal(
      invocationEvidenceHasFlag(evidence, ['git commit'], '--no-verify'),
      true,
    )
    assert.equal(
      invocationEvidenceHasFlag(evidence, ['git'], '--commit'),
      false,
    )
  })

  it('checks shell invocations with and without flags', () => {
    const shell = 'node --require ./setup.cjs lint.mjs --fix'
    assert.equal(shellHasInvocation(shell, ['lint.mjs']), true)
    assert.equal(
      shellHasInvocation(shell, ['lint.mjs'], { flag: '--fix' }),
      true,
    )
    assert.equal(
      shellHasInvocation(shell, ['lint.mjs'], { flag: '--dry-run' }),
      false,
    )
  })
})
