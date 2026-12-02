import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-options-param-mutation/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-options-param-mutation', () => {
  it('flags property assignments on options/opts parameters and allows spread copies or local shadows', () => {
    new RuleTester().run('no-options-param-mutation', rule, {
      valid: [
        {
          code: 'export function run(options: { dry?: boolean }) {\n  const merged = { ...options, dry: true }\n  return merged\n}\n',
        },
        {
          code: 'export function run(options: { dry?: boolean }) {\n  let x = 1\n  x = 2\n  const get = () => ({ dry: false })\n  get().dry = true\n  const other = { dry: false }\n  other.dry = true\n  return { options, x, other }\n}\n',
        },
        {
          code: 'export function run(options: { dry?: boolean }) {\n  const inner = () => {\n    const options = { dry: false }\n    options.dry = true\n    return options\n  }\n  return inner()\n}\n',
        },
        {
          code: 'export function run(options: { dry?: boolean }) {\n  // oxlint-disable-next-line vowen/no-options-param-mutation -- intentional\n  options.dry = true\n}\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(options: { dry?: boolean }) {\n  options.dry = true\n}\n',
          errors: [{ messageId: 'mutated' }],
        },
        {
          code: "export function run(options: Record<string, boolean>) {\n  options['dry'] = true\n}\n",
          errors: [{ messageId: 'mutated' }],
        },
        {
          code: 'export const run = (opts: { retries?: number }) => {\n  const inner = () => {\n    opts.retries = 3\n  }\n  inner()\n}\n',
          errors: [{ messageId: 'mutated' }],
        },
      ],
    })
  })
})
