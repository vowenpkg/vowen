import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  LOCAL_CI_PASSTHROUGH_ENV,
  requestedWorkflowCredentials,
  validateLocalCiPublicArguments,
} from '../../../../../.vowen/scripts/ci/local/credential-contract.mts'

describe('LOCAL_CI_PASSTHROUGH_ENV', () => {
  test('exports expected non-secret environment variable names', () => {
    assert.ok(LOCAL_CI_PASSTHROUGH_ENV.includes('HOME'))
    assert.ok(LOCAL_CI_PASSTHROUGH_ENV.includes('PATH'))
    assert.ok(LOCAL_CI_PASSTHROUGH_ENV.includes('DOCKER_CONFIG'))
    assert.ok(LOCAL_CI_PASSTHROUGH_ENV.includes('LOCAL_CI_RUNNER_IMAGE'))
  })
})

describe('validateLocalCiPublicArguments', () => {
  test('accepts --var, --var=, --var-file, and --var-file= with valid public variables', () => {
    const files = new Map<string, string>([
      ['obj.json', JSON.stringify({ APPLE_ID: 'ci@example.com', FOO: '1=2' })],
      ['arr.json', JSON.stringify([{ name: 'BAR_BAZ', value: 'hello' }])],
    ])
    const readText = (file: string) => {
      const content = files.get(file)
      if (content === undefined) {
        throw new Error(`Missing fixture: ${file}`)
      }
      return content
    }

    assert.doesNotThrow(() =>
      validateLocalCiPublicArguments(
        [
          '--other',
          'ignored',
          '--var',
          'PUBLIC_ONE=alpha',
          '--var=PUBLIC_TWO=beta=gamma',
          '--var-file',
          'obj.json',
          '--var-file=arr.json',
        ],
        { readText },
      ),
    )
  })

  test('rejects invalid --var formats and duplicate names', () => {
    assert.throws(
      () => validateLocalCiPublicArguments(['--var']),
      /unique --var UPPERCASE_NAME=value/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var', 'NO_EQUALS']),
      /unique --var UPPERCASE_NAME=value/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var==leading']),
      /unique --var UPPERCASE_NAME=value/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var=lowercase=1']),
      /unique --var UPPERCASE_NAME=value/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var=1INVALID=1']),
      /unique --var UPPERCASE_NAME=value/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var', 'DUP=1', '--var=DUP=2']),
      /unique --var UPPERCASE_NAME=value/,
    )
  })

  test('rejects declared CI secret-only names passed as public variables', () => {
    assert.throws(
      () => validateLocalCiPublicArguments(['--var', 'BOT_GPG_PRIVATE_KEY=x']),
      /Declared CI secrets cannot use public variables/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var', 'SOCKET_API_TOKEN=secret']),
      /Declared CI secrets cannot use public variables/,
    )
  })

  test('rejects missing, stdin, unreadable, or malformed --var-file inputs', () => {
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file'], {
          readText: () => '{}',
        }),
      /require a readable JSON file/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file='], {
          readText: () => '{}',
        }),
      /require a readable JSON file/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', '-'], {
          readText: () => '{}',
        }),
      /require a readable JSON file/,
    )
    assert.throws(
      () => validateLocalCiPublicArguments(['--var-file', 'vars.json']),
      /require a readable JSON file/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'bad.json'], {
          readText: () => '{not json',
        }),
      /must contain valid JSON/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'primitive.json'], {
          readText: () => '42',
        }),
      /must contain an object or variable list/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'null.json'], {
          readText: () => 'null',
        }),
      /must contain an object or variable list/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'bad-entry.json'], {
          readText: () => '[null]',
        }),
      /Invalid public variable entry/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'bad-type.json'], {
          readText: () => '{"FOO":123}',
        }),
      /require string names and values/,
    )
    assert.throws(
      () =>
        validateLocalCiPublicArguments(['--var-file', 'bad-array-entry.json'], {
          readText: () => '[{"name":1,"value":"a"}]',
        }),
      /require string names and values/,
    )
  })
})

describe('requestedWorkflowCredentials', () => {
  test('extracts sorted unique secrets and variables from dot and bracket expressions', () => {
    const workflow = `
name: CI
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Check expressions
        if: \${{ vars.ENABLE_CHECK == 'a}}''b' && vars['SECOND_VAR'] != "c}}""d" }}
        env:
          TOKEN_A: \${{ secrets.Z_SECRET }}
          TOKEN_B: \${{ secrets['A_SECRET'] }}
          TOKEN_C: \${{ secrets["M_SECRET"] }}
          DUP: \${{ secrets.A_SECRET }}
          NESTED: \${{ foo.secrets.IGNORED }}
          OBJ: \${{ fromJSON('{}') }}
          VAR_A: \${{ vars.APPLE_ID }}
          PLAIN: plain-string
          COUNT: 42
          FLAG: true
        run: echo ok
`
    assert.deepEqual(requestedWorkflowCredentials(workflow), {
      secrets: ['A_SECRET', 'M_SECRET', 'Z_SECRET'],
      variables: ['APPLE_ID', 'ENABLE_CHECK', 'SECOND_VAR'],
    })
  })

  test('rejects invalid YAML, duplicate keys, and unterminated expressions', () => {
    assert.throws(
      () => requestedWorkflowCredentials('jobs:\n  [unclosed'),
      /Workflow YAML is invalid/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('a: 1\na: 2\n'),
      /Workflow YAML is invalid/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('run: "${{ vars.FOO"'),
      /Workflow expression is unterminated/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('run: "${{ \'unterminated }}"'),
      /Workflow expression is unterminated/,
    )
  })

  test('rejects unsupported credential references and secret names in vars', () => {
    assert.throws(
      () => requestedWorkflowCredentials('run: ${{ Secrets.TOKEN }}'),
      /unsupported credential reference/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('run: ${{ secrets[DYNAMIC_KEY] }}'),
      /unsupported credential reference/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('run: ${{ vars.lower_case }}'),
      /unsupported credential reference/,
    )
    assert.throws(
      () => requestedWorkflowCredentials('run: ${{ vars }}'),
      /unsupported credential reference/,
    )
    assert.throws(
      () =>
        requestedWorkflowCredentials('run: ${{ vars.BOT_GPG_PRIVATE_KEY }}'),
      /Declared CI secrets cannot use public variables/,
    )
  })
})
