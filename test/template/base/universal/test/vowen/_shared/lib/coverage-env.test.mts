import assert from 'node:assert/strict'
import { test } from 'node:test'

import { prepareSubprocessCoverageEnv } from '../../../../../../../../template/base/universal/test/vowen/_shared/lib/coverage-env.mts'

test('prepareSubprocessCoverageEnv leaves env untouched when VOWEN_CHILD_V8_COVERAGE_DIR is unset or empty', () => {
  const unsetEnv: NodeJS.ProcessEnv = { COVERAGE: '1' }
  prepareSubprocessCoverageEnv(unsetEnv)
  assert.deepEqual(unsetEnv, { COVERAGE: '1' })

  const emptyEnv: NodeJS.ProcessEnv = {
    COVERAGE: '1',
    VOWEN_CHILD_V8_COVERAGE_DIR: '',
  }
  prepareSubprocessCoverageEnv(emptyEnv)
  assert.deepEqual(emptyEnv, {
    COVERAGE: '1',
    VOWEN_CHILD_V8_COVERAGE_DIR: '',
  })
})

test('prepareSubprocessCoverageEnv sets NODE_V8_COVERAGE from child dir and strips COVERAGE', () => {
  const env: NodeJS.ProcessEnv = {
    COVERAGE: 'true',
    VOWEN_CHILD_V8_COVERAGE_DIR: '/tmp/v8-cov',
  }
  prepareSubprocessCoverageEnv(env)
  assert.equal(env['NODE_V8_COVERAGE'], '/tmp/v8-cov')
  assert.equal('COVERAGE' in env, false)
})

test('prepareSubprocessCoverageEnv preserves an existing NODE_V8_COVERAGE value', () => {
  const env: NodeJS.ProcessEnv = {
    COVERAGE: '1',
    NODE_V8_COVERAGE: '/tmp/existing-cov',
    VOWEN_CHILD_V8_COVERAGE_DIR: '/tmp/v8-cov',
  }
  prepareSubprocessCoverageEnv(env)
  assert.equal(env['NODE_V8_COVERAGE'], '/tmp/existing-cov')
  assert.equal('COVERAGE' in env, false)
})
