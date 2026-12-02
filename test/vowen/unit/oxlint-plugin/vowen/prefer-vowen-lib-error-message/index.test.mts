import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-error-message/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-error-message', () => {
  it('flags hand-rolled instanceof Error ? err.message : String(err) ternaries', () => {
    new RuleTester().run('prefer-vowen-lib-error-message', rule, {
      valid: [
        {
          code: "import { errorMessage } from '.vowen/scripts/errors/message.mts'\nexport const msg = (err: unknown) => errorMessage(err)\n",
        },
        {
          code: [
            'export const badConseq = (err: unknown) => (err instanceof Error ? err.stack : String(err))',
            "export const litConseq = (err: unknown) => (err instanceof Error ? 'x' : String(err))",
            "export const computedConseq = (err: unknown) => (err instanceof Error ? err['message'] : String(err))",
            'export const otherObjConseq = (err: unknown, other: { message: string }) => (err instanceof Error ? other.message : String(err))',
            "export const litAlt = (err: unknown) => (err instanceof Error ? err.message : '')",
            'export const otherFnAlt = (err: unknown, fmt: (v: unknown) => string) => (err instanceof Error ? err.message : fmt(err))',
            'export const memberFnAlt = (err: unknown, obj: { String: (v: unknown) => string }) => (err instanceof Error ? err.message : obj.String(err))',
            'export const zeroArgAlt = (err: unknown) => (err instanceof Error ? err.message : String())',
            'export const otherVarAlt = (err: unknown, other: unknown) => (err instanceof Error ? err.message : String(other))',
            'export const nonBinaryTest = (err: { message: string }) => (err ? err.message : String(err))',
            'export const nonIdLeft = (err: unknown) => ((err as Error) instanceof Error ? (err as Error).message : String(err))',
            'export const nonInstanceof = (err: { message: string }, x: unknown) => (err === x ? err.message : String(err))',
            'export const nonErrorRight = (err: unknown) => (err instanceof TypeError ? err.message : String(err))',
            '',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: 'export const msg = (err: unknown) => (err instanceof Error ? err.message : String(err))\n',
          errors: [{ messageId: 'preferErrorMessage' }],
        },
        {
          code: 'export const out = (e: unknown) => (e instanceof Error ? e.message : String(e))\n',
          errors: [{ messageId: 'preferErrorMessage' }],
        },
      ],
    })
  })
})
