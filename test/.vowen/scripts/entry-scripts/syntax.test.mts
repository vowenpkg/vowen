import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  guardVerdict,
  hasShadowedRunMain,
  hasTopLevelEntryGuard,
  isEntryGuardCondition,
  isFilenameEntryGuard,
  isImportMetaMainMember,
  isMainModuleCall,
  isPipelineInvocation,
  isRunnerIifeCall,
  isSharedRunnerName,
  runMainCallExpr,
  runMainCallInIifeBody,
  runMainCallOf,
  runMainCallVerdict,
  runsPipelineOnImport,
  shortCircuitGuardAction,
  skipSubtree,
  topLevelRunsPipeline,
  unwrapPipelineCall,
  unwrapRunnerCallWrapper,
} from '../../../../.vowen/scripts/entry-scripts/syntax.mts'
import type { EstreeNode } from '../../../../.vowen/scripts/entry-scripts/syntax.mts'

const id = (name: string): EstreeNode => ({ name, type: 'Identifier' })
const str = (value: string): EstreeNode => ({ type: 'Literal', value })
const num = (value: number): EstreeNode => ({ type: 'Literal', value })

const isMainModuleCallNode = (): EstreeNode => ({
  arguments: [{ type: 'MemberExpression' }],
  callee: id('isMainModule'),
  type: 'CallExpression',
})

const importMetaMainNode = (): EstreeNode => ({
  object: { type: 'MetaProperty' },
  property: id('main'),
  type: 'MemberExpression',
})

const processArgv1Node = (): EstreeNode => ({
  object: {
    object: id('process'),
    property: id('argv'),
    type: 'MemberExpression',
  },
  property: num(1),
  type: 'MemberExpression',
})

const runMainCallNode = (argCount: number): EstreeNode => ({
  arguments: Array.from({ length: argCount }, (_, i) => id(`arg${i}`)),
  callee: id('runMain'),
  type: 'CallExpression',
})

describe('entry-scripts/syntax', () => {
  it('recognizes isMainModule calls', () => {
    assert.equal(isMainModuleCall(isMainModuleCallNode()), true)
    assert.equal(
      isMainModuleCall({ callee: id('other'), type: 'CallExpression' }),
      false,
    )
    assert.equal(
      isMainModuleCall({
        callee: { type: 'MemberExpression' },
        type: 'CallExpression',
      }),
      false,
    )
    assert.equal(isMainModuleCall({ type: 'Identifier' }), false)
  })

  it('recognizes import.meta.main member expressions', () => {
    assert.equal(isImportMetaMainMember(importMetaMainNode()), true)
    assert.equal(
      isImportMetaMainMember({
        object: { type: 'MetaProperty' },
        property: id('url'),
        type: 'MemberExpression',
      }),
      false,
    )
    assert.equal(
      isImportMetaMainMember({
        object: id('importMeta'),
        property: id('main'),
        type: 'MemberExpression',
      }),
      false,
    )
    assert.equal(isImportMetaMainMember({ type: 'CallExpression' }), false)
  })

  it('recognizes process.argv[1] filename entry guards', () => {
    assert.equal(
      isFilenameEntryGuard({
        expression: {
          arguments: [str('scripts/cli.mts')],
          callee: {
            object: {
              expression: processArgv1Node(),
              type: 'ChainExpression',
            },
            property: id('endsWith'),
            type: 'MemberExpression',
          },
          type: 'CallExpression',
        },
        type: 'ChainExpression',
      }),
      true,
    )
    assert.equal(
      isFilenameEntryGuard({
        arguments: [str('scripts/cli.js')],
        callee: {
          object: processArgv1Node(),
          property: id('endsWith'),
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      false,
    )
    assert.equal(
      isFilenameEntryGuard({
        arguments: [str('scripts/cli.mts')],
        callee: {
          object: undefined,
          property: id('endsWith'),
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      false,
    )
    assert.equal(
      isFilenameEntryGuard({
        left: processArgv1Node(),
        operator: '===',
        right: str('cli.mts'),
        type: 'BinaryExpression',
      }),
      true,
    )
    assert.equal(
      isFilenameEntryGuard({
        left: str('cli.mts'),
        operator: '==',
        right: processArgv1Node(),
        type: 'BinaryExpression',
      }),
      true,
    )
    assert.equal(
      isFilenameEntryGuard({
        left: processArgv1Node(),
        operator: '!==',
        right: str('cli.mts'),
        type: 'BinaryExpression',
      }),
      false,
    )
    assert.equal(
      isFilenameEntryGuard({
        expression: undefined,
        type: 'ChainExpression',
      }),
      false,
    )
  })

  it('recognizes nested entry guard conditions', () => {
    assert.equal(isEntryGuardCondition(isMainModuleCallNode()), true)
    assert.equal(isEntryGuardCondition(importMetaMainNode()), true)
    assert.equal(
      isEntryGuardCondition({
        left: id('ready'),
        operator: '&&',
        right: isMainModuleCallNode(),
        type: 'LogicalExpression',
      }),
      true,
    )
    assert.equal(
      isEntryGuardCondition({
        left: importMetaMainNode(),
        operator: '||',
        right: id('flag'),
        type: 'LogicalExpression',
      }),
      true,
    )
    assert.equal(
      isEntryGuardCondition({
        left: undefined,
        operator: '===',
        right: undefined,
        type: 'BinaryExpression',
      }),
      false,
    )
    assert.equal(
      isEntryGuardCondition({
        argument: {
          expression: isMainModuleCallNode(),
          type: 'ParenthesizedExpression',
        },
        type: 'UnaryExpression',
      }),
      false,
    )
    assert.equal(
      isEntryGuardCondition({
        argument: isMainModuleCallNode(),
        type: 'ParenthesizedExpression',
      }),
      true,
    )
    assert.equal(
      isEntryGuardCondition({
        argument: undefined,
        type: 'UnaryExpression',
      }),
      false,
    )
    assert.equal(isEntryGuardCondition(id('other')), false)
  })

  it('identifies shared runner names and unwraps wrappers/IIFEs', () => {
    assert.equal(isSharedRunnerName('runMain'), true)
    assert.equal(isSharedRunnerName('runMainAsync'), true)
    assert.equal(isSharedRunnerName('runMainMinimal'), true)
    assert.equal(isSharedRunnerName('runMainMinimalAsync'), true)
    assert.equal(isSharedRunnerName('customMain'), false)
    assert.equal(isSharedRunnerName(undefined), false)

    const call = runMainCallNode(2)
    assert.equal(
      unwrapRunnerCallWrapper({
        argument: call,
        operator: 'void',
        type: 'UnaryExpression',
      }),
      call,
    )
    assert.equal(
      unwrapRunnerCallWrapper({
        argument: call,
        type: 'AwaitExpression',
      }),
      call,
    )
    const notExpr: EstreeNode = {
      argument: call,
      operator: '!',
      type: 'UnaryExpression',
    }
    assert.equal(unwrapRunnerCallWrapper(notExpr), notExpr)

    const voidNoArg: EstreeNode = {
      argument: undefined,
      operator: 'void',
      type: 'UnaryExpression',
    }
    assert.equal(unwrapRunnerCallWrapper(voidNoArg), voidNoArg)

    assert.equal(
      isRunnerIifeCall({
        callee: { type: 'ArrowFunctionExpression' },
        type: 'CallExpression',
      }),
      true,
    )
    assert.equal(
      isRunnerIifeCall({
        callee: { type: 'FunctionExpression' },
        type: 'CallExpression',
      }),
      true,
    )
    assert.equal(isRunnerIifeCall(call), false)
  })

  it('extracts runMain calls from statements, expressions, and IIFEs', () => {
    const call = runMainCallNode(2)
    const stmt: EstreeNode = {
      expression: { argument: call, type: 'AwaitExpression' },
      type: 'ExpressionStatement',
    }
    assert.equal(runMainCallOf(stmt), call)
    assert.equal(runMainCallOf({ type: 'ReturnStatement' }), undefined)
    assert.equal(runMainCallExpr(undefined), undefined)
    assert.equal(runMainCallExpr(id('noop')), undefined)

    const iife: EstreeNode = {
      callee: {
        body: {
          body: [{ type: 'EmptyStatement' }, stmt],
          type: 'BlockStatement',
        },
        type: 'ArrowFunctionExpression',
      },
      type: 'CallExpression',
    }
    assert.equal(runMainCallExpr(iife), call)
    assert.equal(runMainCallInIifeBody(undefined), undefined)
    assert.equal(
      runMainCallInIifeBody({
        body: { body: undefined, type: 'BlockStatement' },
        type: 'FunctionExpression',
      }),
      undefined,
    )
  })

  it('computes runMainCallVerdict and guardVerdict', () => {
    assert.equal(runMainCallVerdict(undefined), 'no-run-main')
    assert.equal(runMainCallVerdict({ type: 'CallExpression' }), 'no-meta')
    assert.equal(runMainCallVerdict(runMainCallNode(1)), 'no-meta')
    assert.equal(runMainCallVerdict(runMainCallNode(2)), undefined)

    assert.equal(
      guardVerdict({ consequent: undefined, type: 'IfStatement' }),
      'no-run-main',
    )
    assert.equal(
      guardVerdict({
        consequent: {
          expression: runMainCallNode(2),
          type: 'ExpressionStatement',
        },
        type: 'IfStatement',
      }),
      undefined,
    )
    assert.equal(
      guardVerdict({
        consequent: {
          body: [
            { type: 'EmptyStatement' },
            { expression: runMainCallNode(1), type: 'ExpressionStatement' },
          ],
          type: 'BlockStatement',
        },
        type: 'IfStatement',
      }),
      'no-meta',
    )
    assert.equal(
      guardVerdict({
        consequent: {
          body: [{ type: 'EmptyStatement' }],
          type: 'BlockStatement',
        },
        type: 'IfStatement',
      }),
      'no-run-main',
    )
  })

  it('extracts shortCircuitGuardAction for && expressions', () => {
    const rightAction = id('mainCall')
    assert.equal(
      shortCircuitGuardAction({
        left: isMainModuleCallNode(),
        operator: '&&',
        right: rightAction,
        type: 'LogicalExpression',
      }),
      rightAction,
    )
    const leftAction = id('fallback')
    assert.equal(
      shortCircuitGuardAction({
        left: leftAction,
        operator: '&&',
        right: importMetaMainNode(),
        type: 'LogicalExpression',
      }),
      leftAction,
    )
    assert.equal(
      shortCircuitGuardAction({
        left: id('a'),
        operator: '&&',
        right: id('b'),
        type: 'LogicalExpression',
      }),
      undefined,
    )
    assert.equal(
      shortCircuitGuardAction({
        left: isMainModuleCallNode(),
        operator: '||',
        right: rightAction,
        type: 'LogicalExpression',
      }),
      undefined,
    )
  })

  it('unwraps pipeline calls and detects top-level pipeline execution', () => {
    assert.equal(unwrapPipelineCall(undefined), undefined)
    const mainCall: EstreeNode = { callee: id('main'), type: 'CallExpression' }
    const chained: EstreeNode = {
      argument: {
        expression: {
          callee: {
            object: {
              argument: mainCall,
              operator: 'void',
              type: 'UnaryExpression',
            },
            property: id('catch'),
            type: 'MemberExpression',
          },
          type: 'CallExpression',
        },
        type: 'ChainExpression',
      },
      type: 'AwaitExpression',
    }
    assert.equal(unwrapPipelineCall(chained), mainCall)
    assert.equal(isPipelineInvocation(chained), true)
    assert.equal(isPipelineInvocation(id('other')), false)

    assert.equal(
      topLevelRunsPipeline([
        {
          declaration: {
            declarations: [
              { id: id('main'), init: { type: 'ArrowFunctionExpression' } },
            ],
            type: 'VariableDeclaration',
          },
          type: 'ExportNamedDeclaration',
        },
        {
          declarations: [{ id: id('res'), init: mainCall }],
          type: 'VariableDeclaration',
        },
      ]),
      true,
    )
    assert.equal(
      topLevelRunsPipeline([
        {
          declarations: undefined,
          type: 'VariableDeclaration',
        },
      ]),
      false,
    )
    assert.equal(
      topLevelRunsPipeline([
        {
          declaration: { id: id('main'), type: 'FunctionDeclaration' },
          type: 'ExportDefaultDeclaration',
        },
        { expression: mainCall, type: 'ExpressionStatement' },
      ]),
      true,
    )
  })

  it('scans source text with runsPipelineOnImport, hasTopLevelEntryGuard, and hasShadowedRunMain', () => {
    skipSubtree()

    assert.equal(
      runsPipelineOnImport(
        'export function main() {}\nvoid main().catch(() => {})',
      ),
      true,
    )
    assert.equal(
      runsPipelineOnImport('const helper = () => {}\nhelper()'),
      false,
    )
    assert.equal(runsPipelineOnImport('function ('), false)

    assert.equal(
      hasTopLevelEntryGuard(
        'if (isMainModule(import.meta.url)) { runMain(main, META) }',
      ),
      true,
    )
    assert.equal(
      hasTopLevelEntryGuard('isMainModule(import.meta.url) && main()'),
      true,
    )
    assert.equal(hasTopLevelEntryGuard('runMain(main, META)'), true)
    assert.equal(
      hasTopLevelEntryGuard(
        'function nested() { if (isMainModule(import.meta.url)) {} }',
      ),
      false,
    )

    assert.equal(hasShadowedRunMain('function runMain() {}'), true)
    assert.equal(hasShadowedRunMain('const runMainAsync = () => {}'), true)
    assert.equal(
      hasShadowedRunMain("import { runMain } from '../process/main/run.mts'"),
      false,
    )
    assert.equal(
      hasShadowedRunMain(
        "import { runMainMinimalAsync } from './process/bootstrap/run.mts'",
      ),
      false,
    )
    assert.equal(
      hasShadowedRunMain("import { helper as runMain } from './local.mts'"),
      true,
    )
    assert.equal(
      hasShadowedRunMain("import { helper } from './local.mts'\nconst x = 1"),
      false,
    )
  })
})
