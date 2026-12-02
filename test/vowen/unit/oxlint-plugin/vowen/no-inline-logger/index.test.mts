import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-inline-logger/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-inline-logger', () => {
  it('flags inline getScriptLogger() calls and rewrites them to the module logger binding', () => {
    new RuleTester().run('no-inline-logger', rule, {
      valid: [
        {
          code: "import { getScriptLogger } from './script-output.mts'\nconst logger = getScriptLogger()\nlogger.log('ok')\n",
        },
        {
          code: "import { getScriptLogger } from './script-output.mts'\nexport const logger = getScriptLogger()\nlogger.log('ok')\n",
        },
        {
          code: 'let cached\nfunction logger() {\n  if (cached === undefined) {\n    cached = getScriptLogger()\n  }\n  return cached\n}\nexport { logger }\n',
        },
      ],
      invalid: [
        {
          code: "import { getScriptLogger } from './script-output.mts'\nconst logger = getScriptLogger()\ngetScriptLogger().log('hi')\n",
          errors: [{ messageId: 'inline' }],
          output:
            "import { getScriptLogger } from './script-output.mts'\nconst logger = getScriptLogger()\nlogger.log('hi')\n",
        },
        {
          code: "import { getScriptLogger } from './script-output.mts'\nimport type { Foo } from './types.mts'\nimport def, * as ns from './other.mts'\nclass Box {\n  constructor(public prop: number) {}\n}\nfunction helper(a: Foo, [b, , ...rest], { c, d = 1, ...objRest }) {\n  try {\n    const fn = function named(x) { return x }\n    const arrow = y => y\n    return [a, b, rest, c, d, objRest, fn, arrow, Box, def, ns]\n  } catch (err) {\n    return err\n  }\n}\ngetScriptLogger().log('one')\ngetScriptLogger().log('two')\nexport { helper }\n",
          errors: [{ messageId: 'inline' }, { messageId: 'inline' }],
          output:
            "import { getScriptLogger } from './script-output.mts'\nimport type { Foo } from './types.mts'\nimport def, * as ns from './other.mts'\n\nconst logger = getScriptLogger()\n\nclass Box {\n  constructor(public prop: number) {}\n}\nfunction helper(a: Foo, [b, , ...rest], { c, d = 1, ...objRest }) {\n  try {\n    const fn = function named(x) { return x }\n    const arrow = y => y\n    return [a, b, rest, c, d, objRest, fn, arrow, Box, def, ns]\n  } catch (err) {\n    return err\n  }\n}\nlogger.log('one')\nlogger.log('two')\nexport { helper }\n",
        },
        {
          code: "'use strict'\ngetScriptLogger().log('no-import')\n",
          errors: [{ messageId: 'inline' }],
        },
        {
          code: "#!/usr/bin/env node\ngetScriptLogger().log('shebang')\n",
          errors: [{ messageId: 'inline' }],
        },
        {
          code: "import { x } from './other.mts'; getScriptLogger().log('same-line')\n",
          errors: [{ messageId: 'inline' }],
        },
        {
          code: "import { getScriptLogger as makeLogger } from './script-output.mts'\nmakeLogger().log('aliased')\n",
          errors: [{ messageId: 'inline' }],
          output: null,
        },
        {
          code: "import { getScriptLogger } from './script-output.mts'\nconst logger = 123\ngetScriptLogger().log('shadowed-logger')\nvoid logger\n",
          errors: [{ messageId: 'inline' }],
          output: null,
        },
        {
          code: "function getScriptLogger() { return console }\ngetScriptLogger().log('local-helper')\n",
          errors: [{ messageId: 'inline' }],
          output: null,
        },
        {
          code: "import { getScriptLogger } from './script-output.mts'\ngetScriptLogger(1).log('with-arg')\ngetScriptLogger().log('valid-fix')\n",
          errors: [{ messageId: 'inline' }, { messageId: 'inline' }],
          output:
            "import { getScriptLogger } from './script-output.mts'\n\nconst logger = getScriptLogger()\n\ngetScriptLogger(1).log('with-arg')\nlogger.log('valid-fix')\n",
        },
        {
          code: "import { getScriptLogger } from './script-output.mts'\ngetScriptLogger().log('before-const')\nconst logger = getScriptLogger()\nvoid logger\n",
          errors: [{ messageId: 'inline' }],
          output: null,
        },
        {
          code: 'let logger = getScriptLogger()\nlet cached = null\nfunction loggerFn() {\n  if (cached === undefined) {\n    cached = getScriptLogger()\n  } else {\n    cached = null\n  }\n  return cached\n}\nexport { logger, loggerFn }\n',
          errors: [{ messageId: 'inline' }, { messageId: 'inline' }],
          output: null,
        },
        {
          code: 'let cached\nfunction notLogger() {\n  if (cached === undefined) {\n    cached = getScriptLogger()\n  }\n  return cached\n}\nfunction badGuard() {\n  cached = getScriptLogger()\n  return cached\n}\nfunction nonIfBlock() {\n  {\n    cached = getScriptLogger()\n  }\n  return cached\n}\nexport { notLogger, badGuard, nonIfBlock }\n',
          errors: [
            { messageId: 'inline' },
            { messageId: 'inline' },
            { messageId: 'inline' },
          ],
          output: null,
        },
        {
          code: 'let cached = null\nfunction logger() {\n  if (cached === undefined) {\n    cached = getScriptLogger()\n  }\n  return cached\n}\nexport { logger }\n',
          errors: [{ messageId: 'inline' }],
          output: null,
        },
      ],
    })
  })

  it('handles defensive AST edge cases cleanly', () => {
    const sharedDecl: Record<string, unknown> = {
      type: 'VariableDeclarator',
      id: { type: 'UnknownPattern' },
      init: null,
      range: [0, 1],
    }
    const program: Record<string, unknown> = {
      type: 'Program',
      range: [0, 17],
      body: [sharedDecl, sharedDecl],
    }
    const block: Record<string, unknown> = {
      type: 'BlockStatement',
      body: [] as unknown[],
    }
    const stmt: Record<string, unknown> = {
      type: 'ExpressionStatement',
      parent: block,
    }
    const assignment: Record<string, unknown> = {
      type: 'AssignmentExpression',
      operator: '=',
      left: { type: 'Identifier', name: 'cached' },
      parent: stmt,
    }
    const call: Record<string, unknown> = {
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'getScriptLogger' },
      optional: false,
      arguments: [],
      range: [0, 17],
      parent: assignment,
    }
    assignment['right'] = call
    stmt['expression'] = assignment
    block['body'] = [stmt]

    const fixes: unknown[] = []
    const listener = rule.create({
      filename: path.join(process.cwd(), 'scripts/example.mts'),
      sourceCode: {
        ast: program,
        text: 'getScriptLogger()',
        visitorKeys: {
          Program: ['body'],
          VariableDeclarator: ['id', 'init'],
        },
      },
      report: (entry: { fix?: (fixer: unknown) => unknown }) => {
        if (entry.fix) {
          fixes.push(
            entry.fix({
              replaceText: (node: unknown, text: string) => ({ node, text }),
              insertTextAfterRange: (range: number[], text: string) => ({
                range,
                text,
              }),
            }),
          )
        }
      },
    } as never)
    listener.CallExpression?.(call as never)
    listener['Program:exit']?.(program as never)
    assert.equal(fixes.length, 1)
  })
})
