import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isProcessEnv,
} from '../../../../../../.config/oxlint-plugin/vowen/use-vowen-canonical-api-token-getter/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('use-vowen-canonical-api-token-getter', () => {
  it('flags direct process.env Vowen token reads outside src/secrets/ unless waived', () => {
    new RuleTester().run('use-vowen-canonical-api-token-getter', rule, {
      valid: [
        {
          filename: 'src/cli.mts',
          code: '// vowen-api-token-getter: allow direct-env\nexport const tok = process.env.SOCKET_API_TOKEN\n',
        },
        {
          filename: 'src/secrets/token.mts',
          code: 'export const tok = process.env.SOCKET_API_TOKEN\n',
        },
        {
          filename: 'src/cli.mts',
          code:
            'const foo = { env: { SOCKET_API_TOKEN: "x" } }\n' +
            'const processCfg = { config: { SOCKET_API_TOKEN: "x" } }\n' +
            'const key = "SOCKET_API_TOKEN"\n' +
            'export const a = foo.env.SOCKET_API_TOKEN\n' +
            'export const b = process.config?.SOCKET_API_TOKEN\n' +
            'export const c = process.env.OTHER_VAR\n' +
            'export const d = process.env["OTHER_VAR"]\n' +
            'export const e = process.env[key]\n' +
            'export const f = processCfg.config.SOCKET_API_TOKEN\n',
        },
      ],
      invalid: [
        {
          filename: 'src/cli.mts',
          code: 'export const tok = process.env.SOCKET_API_TOKEN\n',
          errors: [{ messageId: 'directEnv' }],
        },
        {
          filename: 'src/cli.mts',
          code: "export const tok = process.env['SOCKET_API_KEY']\n",
          errors: [{ messageId: 'directEnv' }],
        },
      ],
    })
  })

  it('handles defensive AST and RuleContext fallbacks', () => {
    assert.equal(isProcessEnv({ type: 'MemberExpression' } as never), false)

    const secretsVisitors = rule.create({
      getFilename: () => '/repo/src/secrets/token.mts',
    } as never)
    assert.deepEqual(secretsVisitors, {})

    const visitors = rule.create({
      sourceCode: { text: '' },
    } as never) as { MemberExpression: (node: unknown) => void }
    visitors.MemberExpression({
      type: 'MemberExpression',
      object: {
        type: 'MemberExpression',
        object: { type: 'Identifier', name: 'process' },
        property: { type: 'Identifier', name: 'env' },
      },
    })
  })
})
