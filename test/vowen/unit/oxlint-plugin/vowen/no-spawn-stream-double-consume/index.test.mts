import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-spawn-stream-double-consume/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-spawn-stream-double-consume', () => {
  it('flags .setEncoding() on buffered spawn child streams', () => {
    new RuleTester().run('no-spawn-stream-double-consume', rule, {
      valid: [
        {
          code: "const { process: child } = spawn('git', ['status'])\nchild.stdout.on('data', chunk => chunk.toString())\n",
        },
        {
          code: "const { process: child } = spawn('git', ['status'])\n// oxlint-disable-next-line vowen/no-spawn-stream-double-consume -- stdio unbuffered\nchild.stdout.setEncoding('utf8')\n",
        },
        {
          code: "let x\nconst [a] = arr\nconst { ...rest } = spawn('git', ['status'])\nconst c = helper.other('git')\nconst c2 = childProc['spawn']('git')\nconst s = foo.bar\nc.process.stdout.setEncoding('utf8')\nc2.process.stdout.setEncoding('utf8')\notherStream.setEncoding('utf8')\nexport { a, rest, s, x }\n",
        },
      ],
      invalid: [
        {
          code: "const { process: child } = spawn('git', ['status'])\nchild.stdout.setEncoding('utf8')\n",
          errors: [{ messageId: 'spawnStreamDoubleConsume' }],
        },
        {
          code: "const c = spawn('git', ['status'])\nconst err = c.process.stderr\nerr.setEncoding('utf8')\n",
          errors: [{ messageId: 'spawnStreamDoubleConsume' }],
        },
        {
          code: "const c = childProc.spawn('git', ['status'])\nconst { process: p } = c\nconst { stdout: s } = p\ns.setEncoding('utf8')\n",
          errors: [{ messageId: 'spawnStreamDoubleConsume' }],
        },
        {
          code: "const p = spawn('git', ['status']).process\np.stdout.setEncoding('utf8')\n",
          errors: [{ messageId: 'spawnStreamDoubleConsume' }],
        },
      ],
    })
  })

  it('guards malformed AST nodes without callee or object', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: { getAllComments: () => [] },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])
    visitors.VariableDeclarator({
      type: 'VariableDeclarator',
      id: { type: 'Identifier', name: 'x' },
      init: { type: 'CallExpression' },
    } as never)
    visitors.VariableDeclarator({
      type: 'VariableDeclarator',
      id: { type: 'Identifier', name: 'y' },
      init: {
        type: 'MemberExpression',
        computed: false,
        property: { type: 'Identifier', name: 'process' },
      },
    } as never)
    visitors.VariableDeclarator({
      type: 'VariableDeclarator',
      id: { type: 'Identifier', name: 'z' },
      init: {
        type: 'MemberExpression',
        computed: false,
        property: { type: 'Identifier', name: 'stdout' },
      },
    } as never)
    visitors.CallExpression({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        computed: false,
        property: { type: 'Identifier', name: 'setEncoding' },
      },
    } as never)
    assert.equal(reported.length, 0)
  })
})
