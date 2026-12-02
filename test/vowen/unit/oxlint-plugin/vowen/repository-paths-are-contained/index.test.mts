import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/repository-paths-are-contained/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('repository-paths-are-contained', () => {
  it('flags imports or reads escaping the repository root while allowing local paths', () => {
    new RuleTester().run('repository-paths-are-contained', rule, {
      valid: [
        {
          filename: 'src/entry.mts',
          packageJson: { name: 'fixture-repo' },
          code: "import { helper } from './helper.mts'\nexport { helper }\n",
        },
        {
          filename: 'src/entry.mts',
          packageJson: { name: 'fixture-repo' },
          code: "import { readFileSync } from 'node:fs'\nexport const info = readFileSync('/proc/cpuinfo', 'utf8')\n",
        },
      ],
      invalid: [
        {
          filename: 'src/entry.mts',
          packageJson: { name: 'fixture-repo' },
          code: "import { secret } from '../../../outside/secret.mts'\nexport { secret }\n",
          errors: [{ messageId: 'escape' }],
        },
        {
          filename: 'src/entry.mts',
          packageJson: { name: 'fixture-repo' },
          code: "import { readFileSync } from 'node:fs'\nexport const hosts = readFileSync('/etc/hosts', 'utf8')\n",
          errors: [{ messageId: 'escape' }],
        },
      ],
    })
  })
})
