import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  classifyVitestCall,
  collectVitestNames,
  getCalleeChain,
  hasModifier,
  isTitledCallWithBody,
} from '../../../../../.config/oxlint-plugin/lib/vitest-fn-call.mts'

import type { AstNode } from '../../../../../.config/oxlint-plugin/lib/rule/types.mts'

describe('vitest-fn-call', () => {
  it('collects vitest, node:test, and general import bindings safely', () => {
    // Non-program input falls back cleanly.
    const emptyRes = collectVitestNames({ type: 'Identifier' })
    assert.equal(emptyRes.importsNodeTest, false)
    assert.equal(emptyRes.fromVitestImport.size, 0)

    const program: AstNode = {
      body: [
        { type: 'ExpressionStatement' },
        // Non-literal source import (missing specifiers / non-literal source).
        {
          source: { type: 'TemplateLiteral' },
          specifiers: [],
          type: 'ImportDeclaration',
        },
        // Non-vitest import adds local binding name.
        {
          source: { type: 'Literal', value: './helpers.mts' },
          specifiers: [
            {
              local: { name: 'describeCustom', type: 'Identifier' },
              type: 'ImportDefaultSpecifier',
            },
          ],
          type: 'ImportDeclaration',
        },
        // node:test import sets importsNodeTest.
        {
          source: { type: 'Literal', value: 'node:test' },
          specifiers: [
            {
              imported: { name: 'describe', type: 'Identifier' },
              local: { name: 'describe', type: 'Identifier' },
              type: 'ImportSpecifier',
            },
          ],
          type: 'ImportDeclaration',
        },
        // vitest import records aliases and strict set.
        {
          source: { type: 'Literal', value: 'vitest' },
          specifiers: [
            {
              imported: { name: 'it', type: 'Identifier' },
              local: { name: 'myIt', type: 'Identifier' },
              type: 'ImportSpecifier',
            },
            {
              imported: { name: 'vi', type: 'Identifier' },
              local: { name: 'vi', type: 'Identifier' },
              type: 'ImportSpecifier',
            },
          ],
          type: 'ImportDeclaration',
        },
      ],
      type: 'Program',
    }

    const info = collectVitestNames(program)
    assert.equal(info.importsNodeTest, true)
    assert.equal(info.importedNames.has('describeCustom'), true)
    assert.equal(info.fromVitestImport.has('myIt'), true)
    assert.equal(info.names.get('myIt'), 'it')
  })

  it('validates titled calls with function bodies', () => {
    assert.equal(isTitledCallWithBody({ type: 'Identifier' }), false)
    assert.equal(
      isTitledCallWithBody({ arguments: [], type: 'CallExpression' }),
      false,
    )
    assert.equal(
      isTitledCallWithBody({
        arguments: [
          { type: 'Literal', value: 123 },
          { type: 'ArrowFunctionExpression' },
        ],
        type: 'CallExpression',
      }),
      false,
    )
    assert.equal(
      isTitledCallWithBody({
        arguments: [
          { type: 'TemplateLiteral' },
          { type: 'FunctionExpression' },
        ],
        type: 'CallExpression',
      }),
      true,
    )
  })

  it('extracts callee chains and classifies vitest calls and modifiers', () => {
    assert.equal(getCalleeChain({ type: 'Identifier' }), undefined)
    assert.equal(getCalleeChain({ type: 'CallExpression' }), undefined)
    assert.equal(
      getCalleeChain({
        callee: {
          computed: true,
          object: { name: 'it', type: 'Identifier' },
          property: { type: 'Literal', value: 'skip' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      undefined,
    )
    assert.equal(
      getCalleeChain({
        callee: { type: 'ArrowFunctionExpression' },
        type: 'CallExpression',
      }),
      undefined,
    )
    assert.deepEqual(
      getCalleeChain({
        callee: {
          callee: {
            computed: false,
            object: { name: 'it', type: 'Identifier' },
            property: { name: 'each', type: 'Identifier' },
            type: 'MemberExpression',
          },
          type: 'CallExpression',
        },
        type: 'CallExpression',
      }),
      ['it', 'each'],
    )

    const names = new Map<string, string>([
      ['describe', 'describe'],
      ['expect', 'expect'],
      ['it', 'it'],
      ['vi', 'vi'],
    ])

    // Computed callee -> undefined.
    assert.equal(
      classifyVitestCall(
        {
          callee: {
            computed: true,
            object: { name: 'it', type: 'Identifier' },
            property: { type: 'Literal', value: 'skip' },
            type: 'MemberExpression',
          },
          type: 'CallExpression',
        },
        names,
      ),
      undefined,
    )

    // Non-test imported vitest binding (vi) -> undefined.
    assert.equal(
      classifyVitestCall(
        { callee: { name: 'vi', type: 'Identifier' }, type: 'CallExpression' },
        names,
      ),
      undefined,
    )

    // Custom describe wrapper.
    const customDescribe = classifyVitestCall(
      {
        arguments: [
          { type: 'Literal', value: 'suite' },
          { type: 'ArrowFunctionExpression' },
        ],
        callee: { name: 'describeUnixOnly', type: 'Identifier' },
        type: 'CallExpression',
      },
      names,
    )
    assert.equal(customDescribe?.kind, 'describe')

    const customIt = classifyVitestCall(
      {
        arguments: [
          { type: 'Literal', value: 'case' },
          { type: 'ArrowFunctionExpression' },
        ],
        callee: { name: 'itWindowsOnly', type: 'Identifier' },
        type: 'CallExpression',
      },
      names,
    )
    assert.equal(customIt?.kind, 'test')

    // Standard call with modifier.
    const skipCall = classifyVitestCall(
      {
        callee: {
          computed: false,
          object: { name: 'it', type: 'Identifier' },
          property: { name: 'skip', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      },
      names,
    )
    assert.ok(skipCall)
    assert.equal(hasModifier(skipCall, 'skip'), true)
    assert.equal(hasModifier(skipCall, 'only'), false)
  })
})
