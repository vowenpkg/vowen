import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/optional-explicit-undefined/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('optional-explicit-undefined', () => {
  it('requires explicit | undefined on optional TypeScript properties and params', () => {
    new RuleTester().run('optional-explicit-undefined', rule, {
      valid: [
        {
          code: 'export interface Config { dry: boolean; opt?: boolean | undefined; nested?: string | (number | undefined) }\n',
        },
        {
          code: 'export class Box { bare? }\n',
        },
        {
          code: 'export interface Hooks { fn?: () => void | undefined; ctor?: new () => object | undefined }\n',
        },
        {
          code: 'export function run(flag?: string | undefined) { return flag }\n',
        },
        {
          code: 'export function run(flag) { return flag }\n',
          filename: 'legacy.js',
        },
      ],
      invalid: [
        {
          code: 'export interface Config { dry?: boolean }\n',
          errors: [{ messageId: 'missingUndefined' }],
          output: 'export interface Config { dry?: boolean | undefined }\n',
        },
        {
          code: "export interface Lit { 'foo-bar'?: string; [Symbol.iterator]?: number }\n",
          errors: [
            { messageId: 'missingUndefined' },
            { messageId: 'missingUndefined' },
          ],
          output:
            "export interface Lit { 'foo-bar'?: string | undefined; [Symbol.iterator]?: number | undefined }\n",
        },
        {
          code: 'export interface Complex { both?: { a: number } & { b: string }; ctor?: new () => object }\n',
          errors: [
            { messageId: 'missingUndefined' },
            { messageId: 'missingUndefined' },
          ],
          output:
            'export interface Complex { both?: ({ a: number } & { b: string }) | undefined; ctor?: (new () => object) | undefined }\n',
        },
        {
          code: 'export class C { prop?: number }\n',
          errors: [{ messageId: 'missingUndefined' }],
          output: 'export class C { prop?: number | undefined }\n',
        },
        {
          code: 'export function run(fn?: () => void) { return fn }\n',
          errors: [{ messageId: 'missingUndefined' }],
          output:
            'export function run(fn?: (() => void) | undefined) { return fn }\n',
        },
        {
          code: 'export type Bag = { value?: unknown; other?: any; nul?: string | null }\n',
          errors: [
            { messageId: 'missingUndefinedAbsorbing' },
            { messageId: 'missingUndefinedAbsorbing' },
            { messageId: 'missingUndefined' },
          ],
          output:
            'export type Bag = { value?: unknown | undefined; other?: any | undefined; nul?: string | null | undefined }\n',
        },
      ],
    })
  })

  it('handles synthetic AST nodes without ranges, sourceCode, or params', () => {
    const reports: Array<{ data?: Record<string, unknown> | undefined }> = []
    const visitors = rule.create({
      filename: 'synthetic.ts',
      report(arg: { data?: Record<string, unknown> | undefined }) {
        reports.push(arg)
      },
    } as never)
    visitors.TSPropertySignature?.({
      type: 'TSPropertySignature',
      optional: true,
      key: { type: 'Identifier', name: 'x' },
      typeAnnotation: {
        type: 'TSTypeAnnotation',
        typeAnnotation: { type: 'TSStringKeyword' },
      },
    } as never)
    visitors.TSPropertySignature?.({
      type: 'TSPropertySignature',
      optional: true,
      key: { type: 'Identifier', name: 'y' },
      typeAnnotation: {
        type: 'TSTypeAnnotation',
        typeAnnotation: { type: 'TSStringKeyword', range: [0, 6] },
      },
    } as never)
    visitors.TSPropertySignature?.({
      type: 'TSPropertySignature',
      optional: true,
      key: { type: 'Identifier', name: 'fn' },
      typeAnnotation: {
        type: 'TSTypeAnnotation',
        typeAnnotation: { type: 'TSFunctionType' },
      },
    } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: undefined,
    } as never)
    assert.equal(reports.length, 3)
    assert.equal(reports[0]?.data?.type, 'T')
    assert.equal(reports[1]?.data?.type, 'T')
  })
})
