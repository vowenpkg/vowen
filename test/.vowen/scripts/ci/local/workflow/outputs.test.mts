import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveLocalCiJobOutputs } from '../../../../../../.vowen/scripts/ci/local/workflow/outputs.mts'

test('resolveLocalCiJobOutputs returns empty object for empty definitions', () => {
  const expanded: string[] = []
  const result = resolveLocalCiJobOutputs({}, undefined, expr => {
    expanded.push(expr)
    return 'unused'
  })
  assert.deepEqual(result, {})
  assert.deepEqual(expanded, [])
})

test('resolveLocalCiJobOutputs preserves literal templates without expressions', () => {
  const result = resolveLocalCiJobOutputs(
    { plain: 'hello-world', empty: '' },
    { version: '1.0.0' },
    () => {
      throw new Error('should not expand')
    },
  )
  assert.deepEqual(result, { plain: 'hello-world', empty: '' })
})

test('resolveLocalCiJobOutputs resolves step outputs and defaults missing values to empty string', () => {
  const result = resolveLocalCiJobOutputs(
    {
      present: '${{ steps.build.outputs.version }}',
      spaced: '${{   steps.build-step.outputs.tag_name   }}',
      missingKey: '${{ steps.build.outputs.missing }}',
    },
    { version: '2.3.4', tag_name: 'v2.3.4' },
    () => {
      throw new Error('should not expand')
    },
  )
  assert.deepEqual(result, {
    present: '2.3.4',
    spaced: 'v2.3.4',
    missingKey: '',
  })
})

test('resolveLocalCiJobOutputs handles undefined stepOutputs', () => {
  const result = resolveLocalCiJobOutputs(
    { out: 'prefix-${{ steps.a.outputs.b }}-suffix' },
    undefined,
    () => {
      throw new Error('should not expand')
    },
  )
  assert.deepEqual(result, { out: 'prefix--suffix' })
})

test('resolveLocalCiJobOutputs delegates non-step expressions to expandExpression', () => {
  const seen: string[] = []
  const result = resolveLocalCiJobOutputs(
    {
      combined:
        '${{ github.ref }}:${{ steps.build.outputs.sha }}:${{ env.TARGET }}',
      multiline: '${{\n  inputs.mode\n}}',
      compound: "${{ steps.build.outputs.ok == 'true' }}",
    },
    { sha: 'abc123' },
    expr => {
      seen.push(expr)
      if (expr.includes('github.ref')) {
        return 'refs/heads/main'
      }
      if (expr.includes('env.TARGET')) {
        return 'prod'
      }
      if (expr.includes('inputs.mode')) {
        return 'fast'
      }
      return 'true'
    },
  )
  assert.deepEqual(result, {
    combined: 'refs/heads/main:abc123:prod',
    multiline: 'fast',
    compound: 'true',
  })
  assert.deepEqual(seen, [
    '${{ github.ref }}',
    '${{ env.TARGET }}',
    '${{\n  inputs.mode\n}}',
    "${{ steps.build.outputs.ok == 'true' }}",
  ])
})
