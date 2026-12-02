import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-console-prefer-logger/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-console-prefer-logger', () => {
  it('flags console calls and autofixes them to getScriptLogger()', () => {
    new RuleTester().run('no-console-prefer-logger', rule, {
      valid: [
        {
          code: "import { getScriptLogger } from './process/script-output.mts'\nconst logger = getScriptLogger()\nlogger.log('ok')\n",
        },
        { code: 'export const hasConsole = typeof console.log\n' },
        { code: 'console.clear()\n' },
      ],
      invalid: [
        {
          code: "import { getScriptLogger } from './process/script-output.mts'\nconst logger = getScriptLogger()\nconsole.log('hello')\nconsole.error('boom')\n",
          errors: [{ messageId: 'banned' }, { messageId: 'banned' }],
          output:
            "import { getScriptLogger } from './process/script-output.mts'\nconst logger = getScriptLogger()\nlogger.log('hello')\nlogger.error('boom')\n",
        },
        {
          code: "import { getScriptLogger } from './process/script-output.mts'\nconst logger = getScriptLogger()\nconsole.warn('careful')\n",
          errors: [{ messageId: 'banned' }],
          output:
            "import { getScriptLogger } from './process/script-output.mts'\nconst logger = getScriptLogger()\nlogger.error('careful')\n",
        },
      ],
    })
  })
})
