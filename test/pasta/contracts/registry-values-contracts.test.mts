import { expect, it, vi } from 'vitest'
import {
  buildQuery,
  describeNpmStatus,
  fetchRecord,
  fetchStringList,
  npmErrorCause,
  shapeWriteFailure,
} from '../../../packages/pasta/src/eco/npm/registry/client.mts'

it.each([
  [
    409,
    'Conflict. The resource already exists or changed underneath this request.',
  ],
  [429, 'Rate limited. Back off before retrying.'],
  [500, undefined],
])('describes registry status %s', (status, expected) => {
  expect(describeNpmStatus(status)).toBe(expected)
})

it.each([
  { value: null, expected: undefined },
  { value: undefined, expected: undefined },
  { value: 42, expected: undefined },
  { value: '', expected: undefined },
  { value: 'plain failure', expected: 'plain failure' },
  { value: {}, expected: undefined },
  { value: { message: '' }, expected: undefined },
  { value: { message: 42 }, expected: undefined },
  { value: { message: 'provider failure' }, expected: 'provider failure' },
])(
  'retains only meaningful registry cause messages $value',
  ({ value, expected }) => {
    expect(npmErrorCause(value)).toBe(expected)
  },
)

it('encodes caller query values and distinguishes unrecognized HTTP failures from transport failures', () => {
  expect(buildQuery({ absent: undefined })).toBe('')
  expect(buildQuery({ 'a b': 'x/y', enabled: false, page: 0 })).toBe(
    '?a%20b=x%2Fy&enabled=false&page=0',
  )
  expect(shapeWriteFailure({ status: 500, message: 'server failure' })).toEqual(
    {
      cause: 'server failure',
      error: 'The npm registry returned 500.',
      status: 500,
      success: false,
    },
  )
  expect(shapeWriteFailure('transport failure')).toEqual({
    cause: 'transport failure',
    error: 'The npm registry could not be reached.',
    status: 0,
    success: false,
  })
})

it.each([null, 42, 'not-a-record'])(
  'treats a reachable nonrecord response %s as empty',
  async response => {
    const json = vi.fn(async () => response)
    expect(
      await fetchRecord('https://registry.example.test/grants', {
        token: 'fixture-token',
        http: { json },
      }),
    ).toEqual({ entries: {}, reachable: true })
    expect(json.mock.calls).toEqual([
      [
        'https://registry.example.test/grants',
        { headers: { authorization: 'Bearer fixture-token' } },
      ],
    ])
  },
)

it('filters list values and distinguishes reachable empty data from a failed request', async () => {
  const json = vi.fn(async () => ['alpha', 1, null, 'beta'])
  const options = { token: 'fixture-token', http: { json } }
  expect(
    await fetchStringList('https://registry.example.test/names', options),
  ).toEqual({ items: ['alpha', 'beta'], reachable: true })
  json.mockResolvedValueOnce({ unexpected: true })
  expect(
    await fetchStringList('https://registry.example.test/names', options),
  ).toEqual({ items: [], reachable: true })
  json.mockRejectedValueOnce(new Error('unreachable'))
  expect(
    await fetchStringList('https://registry.example.test/names', options),
  ).toEqual({ items: [], reachable: false })
  json.mockRejectedValueOnce(new Error('unreachable'))
  expect(
    await fetchRecord('https://registry.example.test/grants', options),
  ).toEqual({ entries: {}, reachable: false })
})
