import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  JudgmentQuestionKey,
  JudgmentQuestions,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'
import {
  assertJudgmentIdentifier,
  assertJudgmentText,
  snapshotJudgmentQuestions,
  snapshotJudgmentState,
  validateJudgmentQuestions,
} from '../../../../../.vowen/scripts/ai/typed-judgment/validation.mts'

function asQuestionKey(key: string): JudgmentQuestionKey {
  return key as JudgmentQuestionKey
}

function nullProto<T extends Record<string, unknown>>(entries: T): T {
  return Object.assign(Object.create(null) as T, entries)
}

function makeQuestions(entries: Record<string, unknown>): JudgmentQuestions {
  return entries as unknown as JudgmentQuestions
}

describe('typed-judgment/validation', () => {
  describe('assertJudgmentIdentifier', () => {
    it('accepts valid lowercase identifiers up to 64 characters', () => {
      assert.doesNotThrow(() => {
        assertJudgmentIdentifier('a', 'test field')
        assertJudgmentIdentifier('valid_key_123', 'test field')
        assertJudgmentIdentifier('a'.repeat(64), 'test field')
      })
    })

    it('rejects invalid or reserved identifiers', () => {
      for (const bad of [
        '',
        '1starts_with_digit',
        'Upper',
        '_leading_underscore',
        'has-dash',
        'a'.repeat(65),
        'constructor',
        'prototype',
      ]) {
        assert.throws(
          () => assertJudgmentIdentifier(bad, 'identifier field'),
          TypeError,
        )
      }
    })
  })

  describe('assertJudgmentText', () => {
    it('accepts bounded plain text including tabs and newlines', () => {
      assert.doesNotThrow(() => {
        assertJudgmentText('ok', 'text field')
        assertJudgmentText('line1\n\t\rline2', 'text field')
        assertJudgmentText('x'.repeat(4096), 'text field')
      })
    })

    it('rejects empty, oversized, or control-character text', () => {
      for (const bad of [
        '',
        'x'.repeat(4097),
        'null\u0000byte',
        'bell\u0007char',
        'vt\u000bchar',
        'ff\u000cchar',
        'esc\u001bchar',
        'del\u007fchar',
      ]) {
        assert.throws(() => assertJudgmentText(bad, 'text field'), TypeError)
      }
    })
  })

  describe('snapshotJudgmentState', () => {
    it('snapshots primitives, dense arrays, null-prototype objects, and shared acyclic refs', () => {
      const shared = { leaf: 'ok' }
      const nullProtoInput = nullProto({
        flag: true,
        nothing: null,
        count: 42,
      })

      const snapshot = snapshotJudgmentState({
        arr: [1, 'two', false, null, { nested_key: 'v' }],
        null_proto: nullProtoInput,
        first_ref: shared,
        second_ref: shared,
      }) as Record<string, unknown>

      assert.equal(Object.getPrototypeOf(snapshot), null)
      assert.deepEqual(snapshot['arr'], [
        1,
        'two',
        false,
        null,
        nullProto({ nested_key: 'v' }),
      ])
      assert.deepEqual(snapshot['null_proto'], nullProtoInput)
      assert.deepEqual(snapshot['first_ref'], nullProto({ leaf: 'ok' }))
      assert.deepEqual(snapshot['second_ref'], nullProto({ leaf: 'ok' }))
      assert.notEqual(snapshot['first_ref'], snapshot['second_ref'])
    })

    it('rejects non-finite numbers and unsupported primitive types', () => {
      for (const bad of [
        NaN,
        Infinity,
        -Infinity,
        undefined,
        1n,
        Symbol('s'),
        () => 'fn',
      ]) {
        assert.throws(() => snapshotJudgmentState(bad), TypeError)
      }
    })

    it('rejects cyclic objects and arrays', () => {
      const obj: Record<string, unknown> = {}
      obj['self'] = obj
      assert.throws(() => snapshotJudgmentState(obj), /cycle/)

      const arr: unknown[] = []
      arr.push(arr)
      assert.throws(() => snapshotJudgmentState(arr), /cycle/)
    })

    it('rejects arrays with symbols, holes, or accessor elements', () => {
      const symArr: unknown[] = [1]
      Object.defineProperty(symArr, Symbol('tag'), { value: 'x' })
      assert.throws(() => snapshotJudgmentState(symArr), /symbol keys/)

      // eslint-disable-next-line no-sparse-arrays
      const sparse = [1, , 3]
      assert.throws(
        () => snapshotJudgmentState(sparse),
        /sparse or accessor array/,
      )

      const accessorArr: unknown[] = []
      Object.defineProperty(accessorArr, 0, {
        enumerable: true,
        get() {
          return 1
        },
      })
      assert.throws(
        () => snapshotJudgmentState(accessorArr),
        /sparse or accessor array/,
      )
    })

    it('rejects custom prototypes, symbol keys, invalid keys, and accessor properties', () => {
      assert.throws(
        () => snapshotJudgmentState(new Date('2026-01-01')),
        /custom prototype/,
      )
      assert.throws(
        () => snapshotJudgmentState(Object.create({ inherited: 1 })),
        /custom prototype/,
      )

      const symObj: Record<string | symbol, unknown> = { ok: 1 }
      symObj[Symbol('s')] = 2
      assert.throws(() => snapshotJudgmentState(symObj), /symbol keys/)

      assert.throws(
        () => snapshotJudgmentState({ BadKey: 1 }),
        /unsafe identifier/,
      )

      const accessorObj: Record<string, unknown> = {}
      Object.defineProperty(accessorObj, 'computed', {
        enumerable: true,
        get() {
          return 123
        },
      })
      assert.throws(() => snapshotJudgmentState(accessorObj), /accessor/)
    })
  })

  describe('snapshotJudgmentQuestions and validateJudgmentQuestions', () => {
    it('snapshots and freezes valid noul, choice, and score questions', () => {
      const questions = makeQuestions({
        [asQuestionKey('is_ready')]: {
          type: 'noul',
          instructions: 'Assess whether the change is coherent.',
          statePaths: ['change.summary', 'change.diff'],
        },
        [asQuestionKey('with_criteria')]: {
          type: 'noul',
          instructions: 'Determine whether the tone is constructive.',
          statePaths: ['comment.body'],
          criteria: {
            true: 'Helpful and specific feedback.',
            false: 'Hostile or unconstructive phrasing.',
          },
        },
        [asQuestionKey('route_kind')]: {
          type: 'choice',
          instructions: 'Pick the best category.',
          statePaths: ['request.kind'],
          openSet: true,
          criteria: {
            docs: 'Documentation updates only.',
            code: 'Source code modifications.',
            other: 'None of the defined categories apply.',
          },
        },
        [asQuestionKey('closed_choice')]: {
          type: 'choice',
          instructions: 'Select binary category.',
          statePaths: [],
          criteria: {
            alpha: 'First category',
            beta: 'Second category',
          },
        },
        [asQuestionKey('quality_level')]: {
          type: 'score',
          instructions: 'Judge overall quality from context.',
          statePaths: ['review.notes'],
          levels: [
            {
              label: 'poor',
              score: 0,
              situation: 'Missing essential context.',
            },
            { label: 'good', score: 1, situation: 'Clear and complete.' },
          ],
        },
      })

      const snapshotted = snapshotJudgmentQuestions(questions, 10)
      assert.equal(Object.isFrozen(snapshotted), true)
      assert.equal(
        Object.isFrozen(snapshotted[asQuestionKey('is_ready')]),
        true,
      )
      assert.equal(
        Object.isFrozen(snapshotted[asQuestionKey('with_criteria')]),
        true,
      )
      assert.equal(
        Object.isFrozen(snapshotted[asQuestionKey('route_kind')]),
        true,
      )
      assert.equal(
        Object.isFrozen(snapshotted[asQuestionKey('quality_level')]),
        true,
      )

      assert.doesNotThrow(() => validateJudgmentQuestions(questions, 10))
    })

    it('rejects non-object, empty, oversized, or invalid-key question collections', () => {
      for (const bad of [null, [], 'str', 123]) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(bad as unknown as JudgmentQuestions, 5),
          /non-object collection/,
        )
      }

      assert.throws(
        () => snapshotJudgmentQuestions(makeQuestions({}), 5),
        /unsupported count/,
      )

      const twoQuestions = makeQuestions({
        q_one: { type: 'noul', instructions: 'Check one.', statePaths: [] },
        q_two: { type: 'noul', instructions: 'Check two.', statePaths: [] },
      })
      assert.throws(
        () => snapshotJudgmentQuestions(twoQuestions, 1),
        /unsupported count/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              BadKey: { type: 'noul', instructions: 'Check.', statePaths: [] },
            }),
            5,
          ),
        /unsafe identifier/,
      )
    })

    it('rejects invalid question wrappers, instructions, and unsupported types', () => {
      for (const bad of [null, [], 'text']) {
        assert.throws(
          () => snapshotJudgmentQuestions(makeQuestions({ q_bad: bad }), 5),
          /non-object question/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_bad: { type: 'noul', instructions: 42, statePaths: [] },
            }),
            5,
          ),
        /non-string instructions/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_bad: { type: 'noul', instructions: '', statePaths: [] },
            }),
            5,
          ),
        /text rejected/,
      )

      for (const opInstruction of [
        'Please add these values together.',
        'Please multiply the items.',
        'Count the entries in the list.',
        'Filter those items carefully.',
        'Compare a date against the deadline.',
        'If it matches then accept it.',
      ]) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_op: {
                  type: 'noul',
                  instructions: opInstruction,
                  statePaths: [],
                },
              }),
              5,
            ),
          /explicit code-owned operation/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_unknown: {
                type: 'freeform',
                instructions: 'Check state.',
                statePaths: [],
              },
            }),
            5,
          ),
        /unsupported type/,
      )
    })

    it('rejects invalid statePaths on questions', () => {
      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_paths: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: 'not-array',
              },
            }),
            5,
          ),
        /invalid path collection/,
      )

      const tooMany = Array.from({ length: 17 }, (_, i) => `item_${i}`)
      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_paths: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: tooMany,
              },
            }),
            5,
          ),
        /invalid path collection/,
      )

      for (const badPath of [123, '', 'Invalid.Path', 'a..b']) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_paths: {
                  type: 'noul',
                  instructions: 'Check state.',
                  statePaths: [badPath],
                },
              }),
              5,
            ),
          /unsafe path/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_paths: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: ['item.a', 'item.a'],
              },
            }),
            5,
          ),
        /duplicate paths/,
      )
    })

    it('rejects invalid noul question fields and criteria', () => {
      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_extra: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: [],
                extra: true,
              },
            }),
            5,
          ),
        /missing or extra fields/,
      )

      for (const badCriteria of [null, [], 'bad']) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_crit: {
                  type: 'noul',
                  instructions: 'Check state.',
                  statePaths: [],
                  criteria: badCriteria,
                },
              }),
              5,
            ),
          /non-object boundary/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_crit: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: [],
                criteria: { true: 'yes' },
              },
            }),
            5,
          ),
        /missing or extra fields/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_crit: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: [],
                criteria: { false: 1, true: 'yes' },
              },
            }),
            5,
          ),
        /non-string boundaries/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_crit: {
                type: 'noul',
                instructions: 'Check state.',
                statePaths: [],
                criteria: { false: '', true: 'yes' },
              },
            }),
            5,
          ),
        /text rejected/,
      )
    })

    it('rejects invalid choice question fields, labels, and criteria', () => {
      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                openSet: false,
                criteria: { a: 'first', b: 'second' },
              },
            }),
            5,
          ),
        /missing or extra fields/,
      )

      for (const badCriteria of [null, [], 'bad']) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_choice: {
                  type: 'choice',
                  instructions: 'Pick one.',
                  statePaths: [],
                  criteria: badCriteria,
                },
              }),
              5,
            ),
          /non-object rubric/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                criteria: { only_one: 'alone' },
              },
            }),
            5,
          ),
        /fewer than two labels/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                criteria: { BadLabel: 'first', good_label: 'second' },
              },
            }),
            5,
          ),
        /unsafe identifier/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                criteria: { a: 123, b: 'second' },
              },
            }),
            5,
          ),
        /non-string text/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                criteria: { a: 'same text', b: 'same text' },
              },
            }),
            5,
          ),
        /duplicate criterion text/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_choice: {
                type: 'choice',
                instructions: 'Pick one.',
                statePaths: [],
                openSet: true,
                criteria: { a: 'first', b: 'second' },
              },
            }),
            5,
          ),
        /no other label/,
      )
    })

    it('rejects invalid score question instructions, counts, and levels', () => {
      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_score: {
                type: 'score',
                instructions: 'Rate from 1 to 5.',
                statePaths: [],
                levels: [
                  { label: 'low', score: 1, situation: 'Bad' },
                  { label: 'high', score: 5, situation: 'Good' },
                ],
              },
            }),
            5,
          ),
        /numeric level reference/,
      )

      for (const badLevels of [
        'not-array',
        [{ label: 'only', score: 1, situation: 'Single' }],
        Array.from({ length: 11 }, (_, i) => ({
          label: `level_${i}`,
          score: i,
          situation: `Situation ${String.fromCharCode(65 + i)}`,
        })),
      ]) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_score: {
                  type: 'score',
                  instructions: 'Rate quality.',
                  statePaths: [],
                  levels: badLevels,
                },
              }),
              5,
            ),
          /unsupported count/,
        )
      }

      for (const badLevel of [null, [], 'level']) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_score: {
                  type: 'score',
                  instructions: 'Rate quality.',
                  statePaths: [],
                  levels: [
                    badLevel,
                    { label: 'high', score: 2, situation: 'Good' },
                  ],
                },
              }),
              5,
            ),
          /non-object level/,
        )
      }

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_score: {
                type: 'score',
                instructions: 'Rate quality.',
                statePaths: [],
                levels: [
                  { label: 'low', score: '1', situation: 'Bad' },
                  { label: 'high', score: 2, situation: 'Good' },
                ],
              },
            }),
            5,
          ),
        /invalid field types/,
      )

      assert.throws(
        () =>
          snapshotJudgmentQuestions(
            makeQuestions({
              q_score: {
                type: 'score',
                instructions: 'Rate quality.',
                statePaths: [],
                levels: [
                  { label: 'low', score: 1, situation: 'Score 1 is bad' },
                  { label: 'high', score: 2, situation: 'Good' },
                ],
              },
            }),
            5,
          ),
        /numeric level reference/,
      )

      for (const duplicateLevels of [
        [
          { label: 'dup', score: 1, situation: 'First' },
          { label: 'dup', score: 2, situation: 'Second' },
        ],
        [
          { label: 'first', score: 1, situation: 'First' },
          { label: 'second', score: 1, situation: 'Second' },
        ],
        [
          { label: 'first', score: 1, situation: 'Same situation' },
          { label: 'second', score: 2, situation: 'Same situation' },
        ],
      ]) {
        assert.throws(
          () =>
            snapshotJudgmentQuestions(
              makeQuestions({
                q_score: {
                  type: 'score',
                  instructions: 'Rate quality.',
                  statePaths: [],
                  levels: duplicateLevels,
                },
              }),
              5,
            ),
          /duplicate or nonfinite data/,
        )
      }
    })
  })
})
