import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/vowen-api-token-env/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('vowen-api-token-env', () => {
  it('rewrites legacy Vowen API token env var names to SOCKET_API_TOKEN unless bootstrap-exempt', () => {
    new RuleTester().run('vowen-api-token-env', rule, {
      valid: [
        {
          code: "export const key = 'SOCKET_API_TOKEN'\nexport const cli = 'VOWEN_CLI_API_TOKEN'\n",
        },
        {
          code: "// vowen-api-token-env: bootstrap\nexport const ALIASES = ['SOCKET_API_KEY', 'VOWEN_SECURITY_API_TOKEN']\n",
        },
        {
          // Self-exempt plugin-internal files skip the rule.
          filename:
            '.config/oxlint-plugin/vowen/vowen-api-token-env/fixture.mts',
          code: "export const ALIAS = 'SOCKET_API_KEY'\n",
        },
        {
          // Non-string literals, interpolated templates, computed/private/non-process.env member accesses.
          code:
            'const suffix = "KEY"\n' +
            'const other = { env: { SOCKET_API_KEY: "x" } }\n' +
            'const obj = { SOCKET_API_KEY: "x" }\n' +
            'export class Box {\n' +
            '  #SOCKET_API_KEY = 1\n' +
            '  read() { return this.#SOCKET_API_KEY }\n' +
            '}\n' +
            'export const num = 42\n' +
            'export const tpl = `SOCKET_API_${suffix}`\n' +
            'export const comp = process.env[suffix]\n' +
            'export const nonEnv = obj.SOCKET_API_KEY\n' +
            'export const nonProc = other.env.SOCKET_API_KEY\n' +
            'export const procCfg = process.config?.SOCKET_API_KEY\n' +
            '// vowen-api-token-env: bootstrap\n' +
            'export const bypassedMember = process.env.VOWEN_SECURITY_API_KEY\n',
        },
      ],
      invalid: [
        {
          code: "export const ENV_VAR = 'SOCKET_API_KEY'\n",
          errors: [{ messageId: 'legacy' }],
          output: "export const ENV_VAR = 'SOCKET_API_TOKEN'\n",
        },
        {
          code: 'export const ENV_TPL = `VOWEN_SECURITY_API_TOKEN`\n',
          errors: [{ messageId: 'legacy' }],
          output: 'export const ENV_TPL = `SOCKET_API_TOKEN`\n',
        },
        {
          code: 'export const tok = process.env.VOWEN_SECURITY_API_KEY\n',
          errors: [{ messageId: 'legacy' }],
          output: 'export const tok = process.env.SOCKET_API_TOKEN\n',
        },
      ],
    })
  })
})
